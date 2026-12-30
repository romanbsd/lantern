import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import { describe, expect, it } from "vitest";
import request from "supertest";

import {
  ApplicationConfigurationSchema,
  OperatorApplicationSchema,
  type CreateApplicationRequest,
} from "@lantern/contracts";
import { knownCapabilities } from "@lantern/agent-runtime";
import type {
  DatabaseClient,
  ApplicationStore,
  SupportInvestigationStore,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { createApp } from "../src/app.js";

type AuthSession = {
  session: {
    id: string;
    userId: string;
  };
  user: {
    id: string;
    email: string;
    name: string;
  };
};

type ApplicationControlRow = {
  application_id: string;
  external_actions_enabled: boolean;
  model_actions_enabled: boolean;
  publishing_enabled: boolean;
  updated_by: string;
  updated_at: string;
};

type FakeDatabase = {
  applicationRows: ApplicationRow[];
  controlsByApplicationId: Map<string, ApplicationControlRow>;
  budgetsByApplicationId: Map<string, string>;
  shouldFailApplicationsQuery: boolean;
};

type ApplicationRow = {
  id: string;
  slug: string;
  name: string;
  status: string;
  default_monthly_budget_micros: string;
  timezone: string;
  created_at: Date;
  updated_at: Date;
  external_actions_enabled: boolean;
  model_actions_enabled: boolean;
  publishing_enabled: boolean;
  configuration: unknown;
};

function applyControlPatch(
  current: ApplicationControlRow,
  values: unknown[],
): ApplicationControlRow {
  const externalActionsEnabled = values[0];
  const modelActionsEnabled = values[1];
  const publishingEnabled = values[2];
  const updatedBy = String(values[3]);
  const applicationId = String(values[4]);
  const next: ApplicationControlRow = {
    application_id: applicationId,
    external_actions_enabled:
      externalActionsEnabled === null
        ? current.external_actions_enabled
        : Boolean(externalActionsEnabled),
    model_actions_enabled:
      modelActionsEnabled === null
        ? current.model_actions_enabled
        : Boolean(modelActionsEnabled),
    publishing_enabled:
      publishingEnabled === null
        ? current.publishing_enabled
        : Boolean(publishingEnabled),
    updated_by: updatedBy,
    updated_at: new Date().toISOString(),
  };
  return next;
}

function buildDatabase(state: FakeDatabase) {
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const statement = String(strings[0]).toLowerCase();

    if (statement.includes("select 1")) {
      return [{ "?column?": 1 }];
    }

    if (statement.includes("select p.id::text")) {
      if (state.shouldFailApplicationsQuery) {
        throw new Error("database failure");
      }
      return state.applicationRows;
    }

    if (statement.includes("update application_controls")) {
      const applicationId = String(values.at(-1) ?? "");
      const current = state.controlsByApplicationId.get(applicationId);
      if (!current) {
        return [];
      }
      const next = applyControlPatch(current, values);
      state.controlsByApplicationId.set(applicationId, next);
      return [
        {
          application_id: next.application_id,
          external_actions_enabled: next.external_actions_enabled,
          model_actions_enabled: next.model_actions_enabled,
          publishing_enabled: next.publishing_enabled,
          updated_at: next.updated_at,
          updated_by: next.updated_by,
        },
      ];
    }

    if (statement.includes("with updated_application as")) {
      const monthlyLimitMicros = String(values[0]);
      const applicationId = String(values[1]);
      if (!state.budgetsByApplicationId.has(applicationId)) return [];
      state.budgetsByApplicationId.set(applicationId, monthlyLimitMicros);
      return [
        {
          application_id: applicationId,
          monthly_limit_micros: monthlyLimitMicros,
          updated_at: new Date().toISOString(),
        },
      ];
    }

    return [];
  }) as unknown as DatabaseClient["sql"];

  return sqlFixtureDatabase(sql);
}

describe("createApp", () => {
  const trustedOrigin = "https://trusted.example";
  const applicationId = "a1111111-1111-4111-8111-111111111111";
  const operator = {
    session: { id: "session-1", userId: "user-1" },
    user: { id: "user-1", email: "operator@example.com", name: "Operator" },
  } satisfies AuthSession;

  it("exposes paid-media planning only to authenticated operators", async () => {
    const database = buildDatabase({
      applicationRows: [],
      controlsByApplicationId: new Map(),
      budgetsByApplicationId: new Map(),
      shouldFailApplicationsQuery: false,
    });
    const base = `/api/applications/${applicationId}/paid-media`;
    const unauthenticated = createApp({
      database,
      sessionResolver: async () => null,
      trustedOrigins: [trustedOrigin],
    });
    expect(
      (await request(unauthenticated).get(`${base}/bindings`)).status,
    ).toBe(401);
    expect(
      (
        await request(unauthenticated)
          .post(`${base}/drafts/preview`)
          .set("Origin", trustedOrigin)
          .send({})
      ).status,
    ).toBe(401);

    const authenticated = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });
    const bindings = await request(authenticated).get(`${base}/bindings`);
    expect(bindings.status).toBe(404);
    expect(bindings.body).toEqual({ error: "PaidMediaNotFound" });
    const draft = await request(authenticated).get(
      `${base}/drafts/77777777-7777-4777-8777-777777777777`,
    );
    expect(draft.status).toBe(404);
    expect(draft.body).toEqual({ error: "PaidMediaDraftNotFound" });
    expect(knownCapabilities).toContain("measurement.collect.paid_media");
  });

  it("fails startup without an authentication provider", () => {
    const database = buildDatabase({
      applicationRows: [],
      controlsByApplicationId: new Map(),
      budgetsByApplicationId: new Map(),
      shouldFailApplicationsQuery: false,
    });
    expect(() =>
      createApp({ database, trustedOrigins: [trustedOrigin] }),
    ).toThrow(/auth instance or session resolver/);
  });

  it("fails startup on an invalid LANTERN_CHATWOOT_TIMEOUT_MS", () => {
    const database = buildDatabase({
      applicationRows: [],
      controlsByApplicationId: new Map(),
      budgetsByApplicationId: new Map(),
      shouldFailApplicationsQuery: false,
    });
    const original = process.env.LANTERN_CHATWOOT_TIMEOUT_MS;
    process.env.LANTERN_CHATWOOT_TIMEOUT_MS = "0";
    try {
      expect(() =>
        createApp({
          database,
          sessionResolver: async () => null,
          trustedOrigins: [trustedOrigin],
        }),
      ).toThrow(/LANTERN_CHATWOOT_TIMEOUT_MS/);
    } finally {
      if (original === undefined)
        delete process.env.LANTERN_CHATWOOT_TIMEOUT_MS;
      else process.env.LANTERN_CHATWOOT_TIMEOUT_MS = original;
    }
  });

  it("logs the templated route, not the raw path, for an unhandled error", async () => {
    const database = buildDatabase({
      applicationRows: [],
      controlsByApplicationId: new Map(),
      budgetsByApplicationId: new Map(),
      shouldFailApplicationsQuery: false,
    });
    const lines: string[] = [];
    const logger = createLogger({
      service: "test",
      level: "error",
      destination: {
        write: (chunk: string) => {
          lines.push(chunk);
        },
      },
    });
    const supportInvestigationStore: SupportInvestigationStore = {
      resolveEndpoint: async () => {
        throw new Error("boom");
      },
      recordConversationRead: async () => {
        throw new Error("unreachable");
      },
      recordMessageRead: async () => {
        throw new Error("unreachable");
      },
      findConversationReceipt: async () => null,
      findMessageReceipt: async () => null,
      purgeExpiredReceipts: async () => 0,
    };
    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
      logger,
      supportInvestigationStore,
    });

    const externalConversationId = "555";
    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/support-investigation/connections/b2222222-2222-4222-8222-222222222222/endpoints/c3333333-3333-4333-8333-333333333333/conversations/${externalConversationId}`,
      )
      .set("Origin", trustedOrigin)
      .set("Idempotency-Key", "test-idempotency-key-1");
    expect(response.status).toBe(500);
    const event = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(event.path).toBe(
      `/api/applications/${applicationId}/support-investigation/connections/:connectionId/endpoints/:endpointId/conversations/:externalConversationId`,
    );
    // Generated UUIDs and timestamps are independent of the route's private
    // parameter and may coincidentally contain "555". Inspect logged content.
    const loggedContent = Object.fromEntries(
      Object.entries(event).filter(
        ([key]) =>
          !["requestId", "traceId", "correlationId", "time"].includes(key),
      ),
    );
    expect(JSON.stringify(loggedContent)).not.toContain(externalConversationId);
  });

  it("returns health status on /healthz without authentication", async () => {
    const database = buildDatabase({
      applicationRows: [],
      controlsByApplicationId: new Map(),
      budgetsByApplicationId: new Map(),
      shouldFailApplicationsQuery: false,
    });

    const app = createApp({
      database,
      sessionResolver: async () => null,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app).get("/healthz");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("returns 401 for protected GET /api/applications without session", async () => {
    const database = buildDatabase({
      applicationRows: [],
      controlsByApplicationId: new Map(),
      budgetsByApplicationId: new Map(),
      shouldFailApplicationsQuery: false,
    });

    const app = createApp({
      database,
      sessionResolver: async () => null,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app).get("/api/applications");
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "unauthorized" });
    const reliability = await request(app).get(
      "/api/applications/11111111-1111-4111-8111-111111111111/capability-reliability/current?capability=a.b&actionType=c",
    );
    expect(reliability.status).toBe(401);
  });

  it("returns application rows for authenticated GET /api/applications", async () => {
    const applications = [
      {
        id: applicationId,
        slug: "application-one",
        name: "Application One",
        status: "active",
        default_monthly_budget_micros: "1000000",
        timezone: "UTC",
        created_at: new Date("2026-01-01T00:00:00.000Z"),
        updated_at: new Date("2026-01-01T00:00:00.000Z"),
        external_actions_enabled: true,
        model_actions_enabled: true,
        publishing_enabled: true,
        configuration: ApplicationConfigurationSchema.parse({
          productSummary: "Application summary",
        }),
      },
    ];

    const database = buildDatabase({
      applicationRows: applications,
      controlsByApplicationId: new Map([
        [
          applicationId,
          {
            application_id: applicationId,
            external_actions_enabled: true,
            model_actions_enabled: true,
            publishing_enabled: true,
            updated_by: "seed",
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ],
      ]),
      budgetsByApplicationId: new Map([[applicationId, "1000000"]]),
      shouldFailApplicationsQuery: false,
    });

    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app).get("/api/applications");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      applications: [
        {
          id: applicationId,
          slug: "application-one",
          name: "Application One",
          status: "active",
          defaultMonthlyBudgetMicros: "1000000",
          timezone: "UTC",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          controls: {
            externalActionsEnabled: true,
            modelActionsEnabled: true,
            publishingEnabled: true,
          },
          configuration: applications[0]?.configuration,
        },
      ],
    });
  });

  it("rejects state-changing controls requests without or untrusted Origin", async () => {
    const database = buildDatabase({
      applicationRows: [],
      controlsByApplicationId: new Map([
        [
          applicationId,
          {
            application_id: applicationId,
            external_actions_enabled: false,
            model_actions_enabled: false,
            publishing_enabled: false,
            updated_by: "seed",
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ],
      ]),
      budgetsByApplicationId: new Map([[applicationId, "1000000"]]),
      shouldFailApplicationsQuery: false,
    });

    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const withNoOrigin = await request(app)
      .patch(`/api/applications/${applicationId}/controls`)
      .send({ externalActionsEnabled: true });
    expect(withNoOrigin.status).toBe(403);
    expect(withNoOrigin.body).toEqual({ error: "untrusted_origin" });

    const withUntrustedOrigin = await request(app)
      .patch(`/api/applications/${applicationId}/controls`)
      .set("Origin", "https://evil.example")
      .send({ externalActionsEnabled: true });
    expect(withUntrustedOrigin.status).toBe(403);
    expect(withUntrustedOrigin.body).toEqual({ error: "untrusted_origin" });
  });

  it("accepts trusted-origin control updates and records operator ID", async () => {
    const applicationControls = new Map<string, ApplicationControlRow>([
      [
        applicationId,
        {
          application_id: applicationId,
          external_actions_enabled: false,
          model_actions_enabled: false,
          publishing_enabled: false,
          updated_by: "seed",
          updated_at: "2026-01-01T00:00:00.000Z",
        },
      ],
    ]);

    const database = buildDatabase({
      applicationRows: [],
      controlsByApplicationId: applicationControls,
      budgetsByApplicationId: new Map([[applicationId, "1000000"]]),
      shouldFailApplicationsQuery: false,
    });

    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app)
      .patch(`/api/applications/${applicationId}/controls`)
      .set("Origin", trustedOrigin)
      .send({ externalActionsEnabled: true });

    expect(response.status).toBe(200);
    expect(response.body.controls.externalActionsEnabled).toBe(true);
    expect(applicationControls.get(applicationId)?.updated_by).toBe("user-1");
    expect(
      applicationControls.get(applicationId)?.external_actions_enabled,
    ).toBe(true);
  });

  it("updates only the selected application's monthly ceiling", async () => {
    const budgets = new Map([
      [applicationId, "1000000"],
      ["b2222222-2222-4222-8222-222222222222", "2000000"],
    ]);
    const database = buildDatabase({
      applicationRows: [],
      controlsByApplicationId: new Map(),
      budgetsByApplicationId: budgets,
      shouldFailApplicationsQuery: false,
    });
    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app)
      .patch(`/api/applications/${applicationId}/budget-limit`)
      .set("Origin", trustedOrigin)
      .send({ monthlyLimitMicros: "125500000" });

    expect(response.status).toBe(200);
    expect(response.body.monthlyLimitMicros).toBe("125500000");
    expect(budgets.get(applicationId)).toBe("125500000");
    expect(budgets.get("b2222222-2222-4222-8222-222222222222")).toBe("2000000");
  });

  it("creates a third application as a draft with all actions disabled", async () => {
    let createdInput: CreateApplicationRequest | null = null;
    let createdCompanyId: string | null = null;
    const applicationStore: ApplicationStore = {
      list: async () => [],
      companyId: async () => null,
      create: async (input, companyId) => {
        createdInput = input;
        createdCompanyId = companyId;
        return OperatorApplicationSchema.parse({
          id: "b3333333-3333-4333-8333-333333333333",
          slug: input.slug,
          name: input.name,
          status: "draft",
          defaultMonthlyBudgetMicros: input.monthlyLimitMicros,
          timezone: input.timezone,
          createdAt: "2026-08-31T00:00:00.000Z",
          updatedAt: "2026-08-31T00:00:00.000Z",
          controls: {
            externalActionsEnabled: false,
            modelActionsEnabled: false,
            publishingEnabled: false,
          },
          configuration: input.configuration,
        });
      },
      updateConfiguration: async () => null,
      updateControls: async () => null,
      updateBudgetLimit: async () => null,
      transitionLifecycle: async () => null,
    };
    const database = buildDatabase({
      applicationRows: [],
      controlsByApplicationId: new Map(),
      budgetsByApplicationId: new Map(),
      shouldFailApplicationsQuery: false,
    });
    const app = createApp({
      database,
      applicationStore,
      operatorCompanyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app)
      .post("/api/applications")
      .set("Origin", trustedOrigin)
      .send({
        slug: "third-app",
        name: "Third App",
        monthlyLimitMicros: "25000000",
        configuration: { productSummary: "A dynamically configured app." },
      });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      slug: "third-app",
      status: "draft",
      controls: {
        externalActionsEnabled: false,
        modelActionsEnabled: false,
        publishingEnabled: false,
      },
    });
    expect(createdInput).toMatchObject({
      timezone: "UTC",
      configuration: { locale: "en", publicHost: null },
    });
    expect(createdCompanyId).toBe("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  });

  it("rejects malformed application IDs with invalid_request", async () => {
    const database = buildDatabase({
      applicationRows: [],
      controlsByApplicationId: new Map(),
      budgetsByApplicationId: new Map(),
      shouldFailApplicationsQuery: false,
    });

    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app)
      .patch("/api/applications/not-a-uuid/controls")
      .set("Origin", trustedOrigin)
      .send({ externalActionsEnabled: true });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("invalid_request");
    expect(Array.isArray(response.body.issues)).toBe(true);
  });

  it("returns generic 500 on internal DB failure without leaking details", async () => {
    const database = buildDatabase({
      applicationRows: [],
      controlsByApplicationId: new Map(),
      budgetsByApplicationId: new Map(),
      shouldFailApplicationsQuery: true,
    });

    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app).get("/api/applications");
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: "internal_error" });
    expect(response.body.message).toBeUndefined();
  });
});
