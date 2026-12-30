import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { IntegrationConnection, Run } from "@lantern/company-model";
import {
  ApplicationIdSchema,
  IntegrationConnectionIdSchema,
  ApplicationConfigurationSchema,
  OperatorApplicationSchema,
  appMarketAccountIdentity,
  appMarketAdapterRevision,
  appMarketCollectionCapability,
  appMarketProvider,
  appMarketReadScope,
  marketScoutingCapability,
  type RunSchedule,
} from "@lantern/contracts";
import type {
  ApplicationStore,
  DatabaseClient,
  IntegrationConnectionStore,
  RunScheduleStore,
} from "@lantern/db";
import type { RunControl } from "../src/routes/runs.js";
import { createApp } from "../src/app.js";
import { testOperatorCommands } from "./helpers/command-services.js";
import { ScheduleCommandService } from "../src/schedule-command-service.js";

const trustedOrigin = "https://trusted.example";
const applicationId = ApplicationIdSchema.parse(
  "a1111111-1111-4111-8111-111111111111",
);
const otherApplicationId = ApplicationIdSchema.parse(
  "a2222222-2222-4222-8222-222222222222",
);
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const operator = {
  session: { id: "session-1", userId: "operator-1" },
  user: { id: "operator-1", email: "operator@example.com", name: "Operator" },
};

function harness() {
  const stored: RunSchedule[] = [];
  let simulateConcurrentCreate = false;
  let appMarketConnectionAvailable = true;
  const createSchedule = vi.fn<RunScheduleStore["create"]>(async (schedule) => {
    stored.push(schedule);
    if (simulateConcurrentCreate) {
      throw Object.assign(new Error("duplicate schedule"), { code: "23505" });
    }
    return schedule;
  });
  const updateSchedule = vi.fn<RunScheduleStore["update"]>(
    async (schedule, expectedVersion) => {
      const index = stored.findIndex((item) => item.id === schedule.id);
      if (index < 0 || stored[index]?.version !== expectedVersion)
        throw new Error("conflict");
      const updated = { ...schedule, version: expectedVersion + 1 };
      stored[index] = updated;
      return updated;
    },
  );
  const schedules = {
    applicationCompanyId: vi.fn(async (id) =>
      id === applicationId ? companyId : null,
    ),
    create: createSchedule,
    get: vi.fn(
      async (appId, scheduleId) =>
        stored.find(
          (item) => item.applicationId === appId && item.id === scheduleId,
        ) ?? null,
    ),
    list: vi.fn(async (appId) =>
      stored.filter((item) => item.applicationId === appId),
    ),
    update: updateSchedule,
    claimDue: async () => [],
    markEnqueued: async () => {},
    releaseClaim: async () => {},
    recordManualRun: vi.fn(async (_appId, _scheduleId, runId) => {
      const index = stored.findIndex((item) => item.id === _scheduleId);
      if (index >= 0 && stored[index])
        stored[index] = { ...stored[index], lastRunId: runId };
    }),
  } satisfies RunScheduleStore;
  const application = OperatorApplicationSchema.parse({
    id: applicationId,
    slug: "scheduled-app",
    name: "Scheduled App",
    status: "active",
    defaultMonthlyBudgetMicros: "1000000",
    timezone: "UTC",
    createdAt: "2026-09-04T00:00:00.000Z",
    updatedAt: "2026-09-04T00:00:00.000Z",
    controls: {
      externalActionsEnabled: false,
      modelActionsEnabled: true,
      publishingEnabled: false,
    },
    configuration: ApplicationConfigurationSchema.parse({
      productSummary: "An application with schedules.",
    }),
  });
  const applications = {
    list: async () => [application],
  } as unknown as ApplicationStore;
  const appMarketConnection: IntegrationConnection = {
    id: "e2222222-2222-4222-8222-222222222222",
    type: "integration_connection",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    scope: "application",
    provider: appMarketProvider,
    displayName: "Public Apple market",
    accountIdentity: appMarketAccountIdentity,
    secretRef: null,
    grantedScopes: [appMarketReadScope],
    capabilities: [appMarketCollectionCapability],
    manifestRevision: appMarketAdapterRevision,
    createdBy: { kind: "human", id: "operator" },
    traceId: companyId,
    causationId: null,
    correlationId: null,
    provenance: [],
    lastCheckedAt: null,
    enabled: true,
    health: { status: "healthy", code: null, message: null, retryAt: null },
    createdAt: "2026-09-04T00:00:00.000Z",
    updatedAt: "2026-09-04T00:00:00.000Z",
  };
  const integrationConnections = {
    get: async (appId: string, connectionId: string) =>
      appMarketConnectionAvailable &&
      appId === applicationId &&
      connectionId === appMarketConnection.id
        ? appMarketConnection
        : null,
  } as unknown as IntegrationConnectionStore;
  const sql = (async () => []) as unknown as DatabaseClient["sql"];
  const database = sqlFixtureDatabase(sql);
  const createRun = vi.fn(
    async (input) =>
      ({
        id: "33333333-3333-4333-8333-333333333333",
        companyId: input.companyId,
        applicationId: input.applicationId,
        role: input.role,
        capability: input.capability,
        input: input.input,
        parentRunId: null,
      }) as Run,
  );
  const runControl = {
    create: createRun,
    get: async () => null,
    cancel: async () => {
      throw new Error("not used");
    },
  } satisfies RunControl;
  const app = createApp({
    database,
    applicationStore: applications,
    scheduleStore: schedules,
    runControl,
    sessionResolver: async () => operator,
    trustedOrigins: [trustedOrigin],
  });
  const scheduleCommands = new ScheduleCommandService(
    applications,
    async () => undefined,
    schedules,
    integrationConnections,
    runControl,
  );
  const commands = testOperatorCommands({
    applicationStore: applications,
    schedules: scheduleCommands,
  });
  return {
    app,
    commands,
    scheduleCommands,
    schedules,
    createRun,
    createSchedule,
    stored,
    simulateConcurrentCreate: () => {
      simulateConcurrentCreate = true;
    },
    removeAppMarketConnection: () => {
      appMarketConnectionAvailable = false;
    },
  };
}

describe("schedule routes", () => {
  it("returns one canonical schedule after an idempotent or concurrent install", async () => {
    const {
      scheduleCommands,
      createSchedule,
      simulateConcurrentCreate,
      stored,
    } = harness();
    simulateConcurrentCreate();

    const installed = await scheduleCommands.installMarketScoutingSchedule(
      applicationId,
      "operator-1",
    );
    const replay = await scheduleCommands.installMarketScoutingSchedule(
      applicationId,
      "operator-1",
    );

    expect(replay).toEqual(installed);
    expect(installed).toMatchObject({
      name: "Continuous market scouting",
      enabled: false,
      template: { capability: marketScoutingCapability },
    });
    expect(createSchedule).toHaveBeenCalledOnce();
    expect(stored).toHaveLength(1);
  });

  it("refuses market scouting installation without an application and company owner", async () => {
    const { scheduleCommands, createSchedule, schedules } = harness();

    await expect(
      scheduleCommands.applicationCompanyId(applicationId),
    ).resolves.toBe(companyId);
    await expect(
      scheduleCommands.installMarketScoutingSchedule(
        otherApplicationId,
        "operator-1",
      ),
    ).rejects.toThrow("not found");
    schedules.applicationCompanyId.mockResolvedValueOnce(null);
    await expect(
      scheduleCommands.applicationCompanyId(applicationId),
    ).rejects.toThrow("not found");
    schedules.applicationCompanyId.mockResolvedValueOnce(null);
    await expect(
      scheduleCommands.installMarketScoutingSchedule(
        applicationId,
        "operator-1",
      ),
    ).rejects.toThrow("not found");

    expect(createSchedule).not.toHaveBeenCalled();
  });

  it("creates and enables only the owned market scouting schedule", async () => {
    const { scheduleCommands, stored } = harness();
    const installed = await scheduleCommands.installMarketScoutingSchedule(
      applicationId,
      "operator-1",
    );

    expect(installed).toMatchObject({
      applicationId,
      name: "Continuous market scouting",
      enabled: false,
      template: {
        role: "growth-scout",
        capability: marketScoutingCapability,
        recipient: "worker",
        input: { schemaVersion: 1 },
      },
    });
    const enabled = await scheduleCommands.setMarketScoutingScheduleEnabled(
      applicationId,
      installed.id,
      true,
      "operator-1",
    );
    expect(enabled).toMatchObject({ id: installed.id, enabled: true });
    expect(
      await scheduleCommands.getOwnedMarketScoutingSchedule(
        applicationId,
        installed.id,
      ),
    ).toMatchObject({ id: installed.id, enabled: true });
    expect(
      await scheduleCommands.getOwnedMarketScoutingSchedule(
        otherApplicationId,
        installed.id,
      ),
    ).toBeNull();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.version).toBe(2);
  });

  it("rejects attempts to control a schedule that belongs to another capability", async () => {
    const { commands, scheduleCommands, stored } = harness();
    await commands.execute(
      {
        type: "growth_mission.start",
        applicationId,
        input: { requestId: "75555555-5555-4555-8555-555555555555" },
      },
      "operator-1",
    );
    expect(stored).toHaveLength(1);
    const mission = stored[0];
    if (!mission)
      throw new Error("Fixture did not persist the growth schedule");

    await expect(
      scheduleCommands.setMarketScoutingScheduleEnabled(
        applicationId,
        mission.id,
        false,
        "operator-1",
      ),
    ).rejects.toThrow("Only the owned market scouting schedule can be changed");
    await expect(
      scheduleCommands.getOwnedMarketScoutingSchedule(
        applicationId,
        mission.id,
      ),
    ).resolves.toBeNull();
  });

  it("installs one bounded mission idempotently and leaves all controls unchanged", async () => {
    const { commands, createSchedule } = harness();
    const command = {
      type: "growth_mission.start" as const,
      applicationId,
      input: { requestId: "55555555-5555-4555-8555-555555555555" },
    };
    const first = await commands.execute(command, "operator-1");
    const replay = await commands.execute(command, "operator-1");
    expect(replay).toEqual(first);
    expect(createSchedule).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({
      name: "Autonomous growth mission",
      enabled: true,
      template: {
        capability: "growth.mission.tick",
        role: "growth-mission",
        input: { missionId: command.input.requestId, intervalDays: 7 },
      },
    });
    expect(JSON.stringify(first)).not.toContain("publishingEnabled");
  });
  it("installs the weekly opportunity review cadence idempotently", async () => {
    const { commands, createSchedule } = harness();
    const command = {
      type: "opportunity_review_cadence.install" as const,
      applicationId,
      input: { requestId: "install-weekly-review-0001" },
    };

    const first = await commands.execute(command, "operator-1");
    const replay = await commands.execute(command, "operator-1");

    expect(replay).toEqual(first);
    expect(createSchedule).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({
      name: "Weekly opportunity review",
      cronExpression: "0 9 * * 1",
      timezone: "UTC",
      template: {
        role: "marketing-director",
        capability: "marketing.opportunity_review",
      },
    });
  });

  it("converges on a concurrently installed opportunity review cadence", async () => {
    const { commands, createSchedule, simulateConcurrentCreate } = harness();
    simulateConcurrentCreate();

    await expect(
      commands.execute(
        {
          type: "opportunity_review_cadence.install",
          applicationId,
          input: { requestId: "concurrent-install-0001" },
        },
        "operator-1",
      ),
    ).resolves.toMatchObject({
      name: "Weekly opportunity review",
      template: { capability: "marketing.opportunity_review" },
    });
    expect(createSchedule).toHaveBeenCalledTimes(1);
  });

  it("installs the application-scoped market scan plan idempotently", async () => {
    const { commands, createSchedule } = harness();
    const command = {
      type: "app_market_scan_plan.install" as const,
      applicationId,
      input: {
        requestId: "install-market-scans-0001",
        connectionId: IntegrationConnectionIdSchema.parse(
          "e2222222-2222-4222-8222-222222222222",
        ),
        country: "US",
        marketKeyword: "mushroom growing",
        keywords: ["mushroom growing", "grow mushrooms"],
        appIds: ["123", "456"],
        studioId: "789",
        freshnessDays: 14,
      },
    };

    const first = await commands.execute(command, "operator-1");
    const replay = await commands.execute(command, "operator-1");

    expect(first).toHaveLength(7);
    expect(replay).toEqual(first);
    expect(createSchedule).toHaveBeenCalledTimes(7);
    expect(first).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "Weekly keyword landscape scan",
          enabled: true,
          template: expect.objectContaining({
            capability: appMarketCollectionCapability,
          }),
        }),
        expect.objectContaining({
          name: "Pre-release keyword snapshot",
          enabled: false,
        }),
      ]),
    );
  });

  it("refuses a market scan plan before mutation when its connection is unavailable", async () => {
    const { commands, createSchedule, removeAppMarketConnection } = harness();
    removeAppMarketConnection();
    await expect(
      commands.execute(
        {
          type: "app_market_scan_plan.install",
          applicationId,
          input: {
            requestId: "install-market-scans-0002",
            connectionId: IntegrationConnectionIdSchema.parse(
              "e2222222-2222-4222-8222-222222222222",
            ),
            country: "US",
            marketKeyword: "mushroom growing",
            keywords: ["mushroom growing"],
            appIds: ["123"],
            studioId: "789",
            freshnessDays: 14,
          },
        },
        "operator-1",
      ),
    ).rejects.toThrow("Integration connection not found");
    expect(createSchedule).not.toHaveBeenCalled();
  });

  it("preflights conflicting installed templates before adding schedules", async () => {
    const { commands, createSchedule, stored } = harness();
    const command = {
      type: "app_market_scan_plan.install" as const,
      applicationId,
      input: {
        requestId: "install-market-scans-0003",
        connectionId: IntegrationConnectionIdSchema.parse(
          "e2222222-2222-4222-8222-222222222222",
        ),
        country: "US",
        marketKeyword: "mushroom growing",
        keywords: ["mushroom growing"],
        appIds: ["123"],
        studioId: "789",
        freshnessDays: 14,
      },
    };
    await commands.execute(command, "operator-1");
    const first = stored[0]!;
    stored[0] = {
      ...first,
      template: { ...first.template, input: { unexpected: true } },
    };

    await expect(commands.execute(command, "operator-1")).rejects.toThrow(
      "already exists with different configuration",
    );
    expect(createSchedule).toHaveBeenCalledTimes(7);
  });

  it("converges when another installer wins each schedule create race", async () => {
    const { commands, createSchedule, simulateConcurrentCreate } = harness();
    simulateConcurrentCreate();
    await expect(
      commands.execute(
        {
          type: "app_market_scan_plan.install",
          applicationId,
          input: {
            requestId: "install-market-scans-0004",
            connectionId: IntegrationConnectionIdSchema.parse(
              "e2222222-2222-4222-8222-222222222222",
            ),
            country: "US",
            marketKeyword: "mushroom growing",
            keywords: ["mushroom growing"],
            appIds: ["123"],
            studioId: "789",
            freshnessDays: 14,
          },
        },
        "operator-1",
      ),
    ).resolves.toHaveLength(7);
    expect(createSchedule).toHaveBeenCalledTimes(7);
  });

  it("admits the deterministic experiment evaluation capability through authenticated schedule creation", async () => {
    const { app } = harness();
    const input = {
      experimentId: "22222222-2222-4222-8222-222222222222",
      collection: {
        connectionId: "33333333-3333-4333-8333-333333333333",
        planKey: "activation",
        planRevision: 1,
        lookIndex: 1,
      },
    };
    const response = await request(app)
      .post(`/api/applications/${applicationId}/schedules`)
      .set("Origin", trustedOrigin)
      .send({
        name: "Evaluate committed look",
        cronExpression: "0 9 * * *",
        timezone: "UTC",
        template: {
          role: "growth-analyst",
          capability: "experiment.evaluate",
          recipient: "experiment-evaluator",
          input,
          schemaRef: "urn:lantern:test",
          schemaHash: "a".repeat(64),
        },
      });
    expect(response.status).toBe(201);
    expect(response.body.schedule).toMatchObject({
      applicationId,
      template: { capability: "experiment.evaluate", input },
    });
  });

  it("creates, pauses, resumes, and manually runs a project-scoped schedule", async () => {
    const { app, createRun } = harness();
    const created = await request(app)
      .post(`/api/applications/${applicationId}/schedules`)
      .set("Origin", trustedOrigin)
      .send({
        name: "Daily research",
        cronExpression: "0 9 * * *",
        timezone: "UTC",
        template: {
          role: "researcher",
          capability: "marketing.research",
          recipient: "worker",
          input: { objective: "Find growth evidence" },
          schemaRef: "urn:lantern:test",
          schemaHash: "a".repeat(64),
        },
      });
    expect(created.status).toBe(201);
    const scheduleId = created.body.schedule.id as string;

    const crossProject = await request(app).get(
      `/api/applications/${otherApplicationId}/schedules`,
    );
    expect(crossProject.body).toEqual({ schedules: [] });

    const paused = await request(app)
      .patch(`/api/applications/${applicationId}/schedules/${scheduleId}`)
      .set("Origin", trustedOrigin)
      .send({ expectedVersion: 1, patch: { enabled: false } });
    expect(paused.status, JSON.stringify(paused.body)).toBe(200);
    const rejected = await request(app)
      .post(
        `/api/applications/${applicationId}/schedules/${scheduleId}/run-now`,
      )
      .set("Origin", trustedOrigin)
      .send({ requestId: "manual-request-0001" });
    expect(rejected.status).toBe(409);

    const resumed = await request(app)
      .patch(`/api/applications/${applicationId}/schedules/${scheduleId}`)
      .set("Origin", trustedOrigin)
      .send({ expectedVersion: 2, patch: { enabled: true } });
    expect(resumed.status).toBe(200);
    const run = await request(app)
      .post(
        `/api/applications/${applicationId}/schedules/${scheduleId}/run-now`,
      )
      .set("Origin", trustedOrigin)
      .send({ requestId: "manual-request-0001" });
    expect(run.status).toBe(202);
    expect(createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        capability: "marketing.research",
        idempotencyKey: expect.stringMatching(
          /^schedule:.*:manual:[a-f0-9]{64}$/,
        ),
      }),
    );
  });

  it("rejects an unregistered capability before persistence", async () => {
    const { app, createSchedule } = harness();
    const response = await request(app)
      .post(`/api/applications/${applicationId}/schedules`)
      .set("Origin", trustedOrigin)
      .send({
        name: "Unknown work",
        cronExpression: "0 9 * * *",
        timezone: "UTC",
        template: {
          role: "researcher",
          capability: "unknown.capability",
          recipient: "worker",
          input: {},
          schemaRef: "urn:lantern:test",
          schemaHash: "a".repeat(64),
        },
      });
    expect(response.status).toBe(400);
    expect(createSchedule).not.toHaveBeenCalled();
  });
});
