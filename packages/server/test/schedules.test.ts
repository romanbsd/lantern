import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Run } from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  OperatorApplicationSchema,
  type RunSchedule,
} from "@lantern/contracts";
import type {
  ApplicationStore,
  DatabaseClient,
  RunScheduleStore,
} from "@lantern/db";
import type { RunControl } from "../src/routes/runs.js";
import { createApp } from "../src/app.js";
import { OperatorCommandService } from "../src/operator-command-service.js";

const trustedOrigin = "https://trusted.example";
const applicationId = "a1111111-1111-4111-8111-111111111111";
const otherApplicationId = "a2222222-2222-4222-8222-222222222222";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const operator = {
  session: { id: "session-1", userId: "operator-1" },
  user: { id: "operator-1", email: "operator@example.com", name: "Operator" },
};

function harness() {
  let stored: RunSchedule | null = null;
  let simulateConcurrentCreate = false;
  const createSchedule = vi.fn<RunScheduleStore["create"]>(async (schedule) => {
    stored = schedule;
    if (simulateConcurrentCreate) {
      throw Object.assign(new Error("duplicate schedule"), { code: "23505" });
    }
    return schedule;
  });
  const updateSchedule = vi.fn<RunScheduleStore["update"]>(
    async (schedule, expectedVersion) => {
      if (stored?.version !== expectedVersion) throw new Error("conflict");
      stored = { ...schedule, version: expectedVersion + 1 };
      return stored;
    },
  );
  const schedules: RunScheduleStore = {
    applicationCompanyId: async (id) =>
      id === applicationId ? companyId : null,
    create: createSchedule,
    get: vi.fn(async (appId, scheduleId) =>
      stored?.applicationId === appId && stored.id === scheduleId
        ? stored
        : null,
    ),
    list: vi.fn(async (appId) =>
      stored?.applicationId === appId ? [stored] : [],
    ),
    update: updateSchedule,
    claimDue: async () => [],
    markEnqueued: async () => {},
    releaseClaim: async () => {},
    recordManualRun: vi.fn(async (_appId, _scheduleId, runId) => {
      if (stored) stored = { ...stored, lastRunId: runId };
    }),
  };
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
  const sql = (async () => []) as unknown as DatabaseClient["sql"];
  const database = { sql, db: {} as never, close: async () => {} };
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
  const commands = new OperatorCommandService(
    applications,
    {} as never,
    {} as never,
    async () => undefined,
    undefined,
    undefined,
    runControl,
    schedules,
  );
  return {
    app,
    commands,
    createRun,
    createSchedule,
    simulateConcurrentCreate: () => {
      simulateConcurrentCreate = true;
    },
  };
}

describe("schedule routes", () => {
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
