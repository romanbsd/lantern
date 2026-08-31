import { describe, expect, it } from "vitest";
import request from "supertest";

import {
  OperatorProjectSchema,
  type CreateApplicationRequest,
} from "@lantern/contracts";
import type { DatabaseClient, ProjectStore } from "@lantern/db";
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

type ProjectControlRow = {
  project_id: string;
  external_actions_enabled: boolean;
  model_actions_enabled: boolean;
  publishing_enabled: boolean;
  updated_by: string;
  updated_at: string;
};

type FakeDatabase = {
  projectRows: ProjectRow[];
  controlsByProjectId: Map<string, ProjectControlRow>;
  budgetsByProjectId: Map<string, string>;
  shouldFailProjectsQuery: boolean;
};

type ProjectRow = {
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
  current: ProjectControlRow,
  values: unknown[],
): ProjectControlRow {
  const externalActionsEnabled = values[0];
  const modelActionsEnabled = values[1];
  const publishingEnabled = values[2];
  const updatedBy = String(values[3]);
  const projectId = String(values[4]);
  const next: ProjectControlRow = {
    project_id: projectId,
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
      if (state.shouldFailProjectsQuery) {
        throw new Error("database failure");
      }
      return state.projectRows;
    }

    if (statement.includes("update project_controls")) {
      const projectId = String(values.at(-1) ?? "");
      const current = state.controlsByProjectId.get(projectId);
      if (!current) {
        return [];
      }
      const next = applyControlPatch(current, values);
      state.controlsByProjectId.set(projectId, next);
      return [
        {
          project_id: next.project_id,
          external_actions_enabled: next.external_actions_enabled,
          model_actions_enabled: next.model_actions_enabled,
          publishing_enabled: next.publishing_enabled,
          updated_at: next.updated_at,
          updated_by: next.updated_by,
        },
      ];
    }

    if (statement.includes("with updated_project as")) {
      const monthlyLimitMicros = String(values[0]);
      const projectId = String(values[1]);
      if (!state.budgetsByProjectId.has(projectId)) return [];
      state.budgetsByProjectId.set(projectId, monthlyLimitMicros);
      return [
        {
          project_id: projectId,
          monthly_limit_micros: monthlyLimitMicros,
          updated_at: new Date().toISOString(),
        },
      ];
    }

    return [];
  }) as unknown as DatabaseClient["sql"];

  return {
    sql,
    db: {} as never,
    close: async () => {},
  } as DatabaseClient;
}

describe("createApp", () => {
  const trustedOrigin = "https://trusted.example";
  const projectId = "a1111111-1111-4111-8111-111111111111";
  const operator = {
    session: { id: "session-1", userId: "user-1" },
    user: { id: "user-1", email: "operator@example.com", name: "Operator" },
  } satisfies AuthSession;

  it("fails startup without an authentication provider", () => {
    const database = buildDatabase({
      projectRows: [],
      controlsByProjectId: new Map(),
      budgetsByProjectId: new Map(),
      shouldFailProjectsQuery: false,
    });
    expect(() =>
      createApp({ database, trustedOrigins: [trustedOrigin] }),
    ).toThrow(/auth instance or session resolver/);
  });

  it("returns health status on /healthz without authentication", async () => {
    const database = buildDatabase({
      projectRows: [],
      controlsByProjectId: new Map(),
      budgetsByProjectId: new Map(),
      shouldFailProjectsQuery: false,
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

  it("returns 401 for protected GET /api/projects without session", async () => {
    const database = buildDatabase({
      projectRows: [],
      controlsByProjectId: new Map(),
      budgetsByProjectId: new Map(),
      shouldFailProjectsQuery: false,
    });

    const app = createApp({
      database,
      sessionResolver: async () => null,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app).get("/api/projects");
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "unauthorized" });
  });

  it("returns project rows for authenticated GET /api/projects", async () => {
    const projects = [
      {
        id: projectId,
        slug: "project-one",
        name: "Project One",
        status: "active",
        default_monthly_budget_micros: "1000000",
        timezone: "UTC",
        created_at: new Date("2026-01-01T00:00:00.000Z"),
        updated_at: new Date("2026-01-01T00:00:00.000Z"),
        external_actions_enabled: true,
        model_actions_enabled: true,
        publishing_enabled: true,
        configuration: {
          publicHost: null,
          locale: "en",
          productSummary: "Project summary",
          analytics: { ga4PropertyId: null, searchConsoleSiteUrl: null },
          contentPolicy: { allowedTopics: [], forbiddenTopics: [] },
        },
      },
    ];

    const database = buildDatabase({
      projectRows: projects,
      controlsByProjectId: new Map([
        [
          projectId,
          {
            project_id: projectId,
            external_actions_enabled: true,
            model_actions_enabled: true,
            publishing_enabled: true,
            updated_by: "seed",
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ],
      ]),
      budgetsByProjectId: new Map([[projectId, "1000000"]]),
      shouldFailProjectsQuery: false,
    });

    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app).get("/api/projects");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      projects: [
        {
          id: projectId,
          slug: "project-one",
          name: "Project One",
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
          configuration: projects[0]?.configuration,
        },
      ],
    });
  });

  it("rejects state-changing controls requests without or untrusted Origin", async () => {
    const database = buildDatabase({
      projectRows: [],
      controlsByProjectId: new Map([
        [
          projectId,
          {
            project_id: projectId,
            external_actions_enabled: false,
            model_actions_enabled: false,
            publishing_enabled: false,
            updated_by: "seed",
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ],
      ]),
      budgetsByProjectId: new Map([[projectId, "1000000"]]),
      shouldFailProjectsQuery: false,
    });

    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const withNoOrigin = await request(app)
      .patch(`/api/projects/${projectId}/controls`)
      .send({ externalActionsEnabled: true });
    expect(withNoOrigin.status).toBe(403);
    expect(withNoOrigin.body).toEqual({ error: "untrusted_origin" });

    const withUntrustedOrigin = await request(app)
      .patch(`/api/projects/${projectId}/controls`)
      .set("Origin", "https://evil.example")
      .send({ externalActionsEnabled: true });
    expect(withUntrustedOrigin.status).toBe(403);
    expect(withUntrustedOrigin.body).toEqual({ error: "untrusted_origin" });
  });

  it("accepts trusted-origin control updates and records operator ID", async () => {
    const projectControls = new Map<string, ProjectControlRow>([
      [
        projectId,
        {
          project_id: projectId,
          external_actions_enabled: false,
          model_actions_enabled: false,
          publishing_enabled: false,
          updated_by: "seed",
          updated_at: "2026-01-01T00:00:00.000Z",
        },
      ],
    ]);

    const database = buildDatabase({
      projectRows: [],
      controlsByProjectId: projectControls,
      budgetsByProjectId: new Map([[projectId, "1000000"]]),
      shouldFailProjectsQuery: false,
    });

    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app)
      .patch(`/api/projects/${projectId}/controls`)
      .set("Origin", trustedOrigin)
      .send({ externalActionsEnabled: true });

    expect(response.status).toBe(200);
    expect(response.body.controls.externalActionsEnabled).toBe(true);
    expect(projectControls.get(projectId)?.updated_by).toBe("user-1");
    expect(projectControls.get(projectId)?.external_actions_enabled).toBe(true);
  });

  it("updates only the selected project's monthly ceiling", async () => {
    const budgets = new Map([
      [projectId, "1000000"],
      ["b2222222-2222-4222-8222-222222222222", "2000000"],
    ]);
    const database = buildDatabase({
      projectRows: [],
      controlsByProjectId: new Map(),
      budgetsByProjectId: budgets,
      shouldFailProjectsQuery: false,
    });
    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app)
      .patch(`/api/projects/${projectId}/budget-limit`)
      .set("Origin", trustedOrigin)
      .send({ monthlyLimitMicros: "125500000" });

    expect(response.status).toBe(200);
    expect(response.body.monthlyLimitMicros).toBe("125500000");
    expect(budgets.get(projectId)).toBe("125500000");
    expect(budgets.get("b2222222-2222-4222-8222-222222222222")).toBe("2000000");
  });

  it("creates a third application as a draft with all actions disabled", async () => {
    let createdInput: CreateApplicationRequest | null = null;
    const projectStore: ProjectStore = {
      list: async () => [],
      create: async (input) => {
        createdInput = input;
        return OperatorProjectSchema.parse({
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
    };
    const database = buildDatabase({
      projectRows: [],
      controlsByProjectId: new Map(),
      budgetsByProjectId: new Map(),
      shouldFailProjectsQuery: false,
    });
    const app = createApp({
      database,
      projectStore,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app)
      .post("/api/projects")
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
  });

  it("rejects malformed project IDs with invalid_request", async () => {
    const database = buildDatabase({
      projectRows: [],
      controlsByProjectId: new Map(),
      budgetsByProjectId: new Map(),
      shouldFailProjectsQuery: false,
    });

    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app)
      .patch("/api/projects/not-a-uuid/controls")
      .set("Origin", trustedOrigin)
      .send({ externalActionsEnabled: true });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("invalid_request");
    expect(Array.isArray(response.body.issues)).toBe(true);
  });

  it("returns generic 500 on internal DB failure without leaking details", async () => {
    const database = buildDatabase({
      projectRows: [],
      controlsByProjectId: new Map(),
      budgetsByProjectId: new Map(),
      shouldFailProjectsQuery: true,
    });

    const app = createApp({
      database,
      sessionResolver: async () => operator,
      trustedOrigins: [trustedOrigin],
    });

    const response = await request(app).get("/api/projects");
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: "internal_error" });
    expect(response.body.message).toBeUndefined();
  });
});
