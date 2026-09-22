import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseClient } from "@lantern/db";
import type * as LanternDb from "@lantern/db";
import type { RunSchedule, RunScheduleInput } from "@lantern/contracts";
import { CompanySchemaId, companySchemaDocument } from "@lantern/company-model";
import { schemaHash } from "@lantern/agent-runtime";

const fixture = vi.hoisted(() => ({
  application: null as { company_id: string; configuration: unknown } | null,
  connection: null as Record<string, unknown> | null,
  schedules: [] as RunSchedule[],
}));

vi.mock("@lantern/db", async (importOriginal) => {
  const actual = await importOriginal<typeof LanternDb>();
  return {
    ...actual,
    PostgresIntegrationConnectionStore: class {
      async get() {
        return fixture.connection;
      }
    },
    PostgresScheduleStore: class {
      async list() {
        return [...fixture.schedules];
      }
      async create(schedule: RunSchedule) {
        fixture.schedules.push(schedule);
        return schedule;
      }
      async update(schedule: RunSchedule, expectedVersion: number) {
        const index = fixture.schedules.findIndex(
          (item) => item.id === schedule.id,
        );
        if (index < 0 || fixture.schedules[index]?.version !== expectedVersion)
          throw new Error("schedule version conflict");
        fixture.schedules[index] = schedule;
        return schedule;
      }
    },
  };
});

import {
  buildPosthogContractSchedules,
  PosthogContractScheduleService,
} from "../src/posthog-contract-schedules.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const options = {
  connectionId,
  lookbackDays: 28,
  freshnessHours: 48,
  consentCaveat: "Only consented aggregate events.",
  coverageCaveat: "Some sessions have no product events.",
};
const now = "2026-09-22T00:00:00.000Z";
const fakeSql = Object.assign(
  async (strings: TemplateStringsArray) =>
    strings.join(" ").includes("FROM applications app")
      ? fixture.application
        ? [fixture.application]
        : []
      : [],
  { begin: async (run: (sql: unknown) => Promise<unknown>) => run(fakeSql) },
) as unknown as DatabaseClient["sql"];
const audit = vi.fn(async () => {});
const logger = { info: vi.fn() };

function service() {
  return new PosthogContractScheduleService(
    fakeSql,
    audit,
    logger as never,
    () => new Date(now),
  );
}

function setContract(
  events: string[],
  funnels?: { key: string; steps: string[] }[],
) {
  fixture.application = {
    company_id: companyId,
    configuration: {
      productSummary: "Spore",
      analytics: {
        posthogEventSchema: {
          version: "v1",
          events,
          ...(funnels ? { funnels } : {}),
        },
      },
    },
  };
}

function managed(
  definition: RunScheduleInput,
  createdBy = "lantern-posthog-contract",
): RunSchedule {
  return {
    ...definition,
    id: randomUUID(),
    companyId,
    applicationId,
    version: 1,
    nextScheduledAt: now,
    nextRunAt: now,
    lastScheduledAt: null,
    lastRunId: null,
    skippedOccurrences: 0,
    createdBy,
    createdAt: now,
    updatedAt: now,
  } as RunSchedule;
}

function definition(event: string) {
  return buildPosthogContractSchedules({
    events: [event],
    collection: options,
    schemaRef: CompanySchemaId,
    schemaHash: schemaHash(companySchemaDocument()),
  })[0]!.schedule;
}

describe("PostHog managed contract schedule service", () => {
  beforeEach(() => {
    setContract(["session_started"]);
    fixture.connection = {
      applicationId,
      scope: "application",
      provider: "posthog",
      enabled: true,
      secretRef: "LANTERN_POSTHOG_TEST_KEY",
      accountIdentity: "12345",
      capabilities: ["measurement.collect.posthog"],
      grantedScopes: ["query:read", "project:read", "event_definition:read"],
    };
    fixture.schedules = [];
    audit.mockClear();
    logger.info.mockClear();
  });

  it("fails closed when the application, contract, or connection is missing", async () => {
    const scheduling = service();
    fixture.application = null;
    await expect(scheduling.preview(applicationId, options)).rejects.toThrow(
      "Application not found",
    );
    fixture.application = {
      company_id: companyId,
      configuration: { productSummary: "Spore" },
    };
    await expect(scheduling.preview(applicationId, options)).rejects.toThrow(
      "no PostHog event contract",
    );
    setContract(["session_started"]);
    fixture.connection = null;
    await expect(scheduling.preview(applicationId, options)).rejects.toThrow(
      "connection not found",
    );
  });

  it.each([
    ["another application", { applicationId: companyId }],
    ["company scope", { scope: "company" }],
    ["wrong provider", { provider: "other" }],
    ["disabled", { enabled: false }],
    ["missing secret", { secretRef: null }],
    ["invalid project ID", { accountIdentity: "not-numeric" }],
    ["missing capability", { capabilities: [] }],
    [
      "missing query scope",
      { grantedScopes: ["project:read", "event_definition:read"] },
    ],
    [
      "missing project scope",
      { grantedScopes: ["query:read", "event_definition:read"] },
    ],
    [
      "missing catalog scope",
      { grantedScopes: ["query:read", "project:read"] },
    ],
  ])("refuses %s", async (_label, override) => {
    fixture.connection = { ...fixture.connection, ...override };
    await expect(service().preview(applicationId, options)).rejects.toThrow(
      "read scopes is required",
    );
  });

  it("previews create, unchanged, update, and disable without touching custom schedules", async () => {
    const scheduling = service();
    expect(
      (await scheduling.preview(applicationId, options)).changes,
    ).toMatchObject([{ event: "session_started", action: "create" }]);
    const existing = managed(definition("session_started"));
    const stale = managed(definition("old_event"));
    const custom = managed(
      { ...definition("custom_event"), name: "Custom" },
      "operator",
    );
    fixture.schedules = [existing, stale, custom];
    expect(
      (await scheduling.preview(applicationId, options)).changes,
    ).toMatchObject([
      { event: "session_started", action: "unchanged" },
      { event: null, action: "disable" },
    ]);
    fixture.schedules[0] = { ...existing, enabled: false };
    expect(
      (await scheduling.preview(applicationId, options)).changes[0],
    ).toMatchObject({ action: "update" });
    fixture.schedules[0] = { ...existing, createdBy: "operator" };
    await expect(scheduling.preview(applicationId, options)).rejects.toThrow(
      "non-managed schedule",
    );
    fixture.schedules = [
      {
        ...stale,
        template: { ...stale.template, capability: "other.capability" },
      },
    ];
    await expect(scheduling.preview(applicationId, options)).rejects.toThrow(
      "capability was changed",
    );
  });

  it("applies one preview atomically, converges on replay, and audits managed IDs", async () => {
    const scheduling = service();
    const preview = await scheduling.preview(applicationId, options);
    await expect(
      scheduling.apply(
        applicationId,
        {
          ...options,
          requestId: randomUUID(),
          expectedPlanSha256: "a".repeat(64),
        },
        "operator-1",
      ),
    ).rejects.toThrow("preview again");
    const input = {
      ...options,
      requestId: randomUUID(),
      expectedPlanSha256: preview.planSha256,
    };
    const first = await scheduling.apply(applicationId, input, "operator-1");
    expect(first.scheduleIds).toHaveLength(1);
    expect(fixture.schedules).toHaveLength(1);
    expect(
      (await scheduling.apply(applicationId, input, "operator-1")).scheduleIds,
    ).toEqual(first.scheduleIds);
    expect(fixture.schedules).toHaveLength(1);
    fixture.schedules[0] = { ...fixture.schedules[0]!, enabled: false };
    const pausedPreview = await scheduling.preview(applicationId, options);
    expect(pausedPreview.changes[0]?.action).toBe("update");
    await scheduling.apply(
      applicationId,
      {
        ...options,
        requestId: randomUUID(),
        expectedPlanSha256: pausedPreview.planSha256,
      },
      "operator-1",
    );
    expect(fixture.schedules[0]!.enabled).toBe(true);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "posthog.contract_schedules.reconciled",
        applicationId,
        actor: { kind: "human", id: "operator-1" },
      }),
    );
    expect(logger.info).toHaveBeenCalled();
    setContract(["new_event"]);
    const revised = await scheduling.preview(applicationId, options);
    expect(revised.changes.map((item) => item.action)).toEqual([
      "create",
      "disable",
    ]);
    await scheduling.apply(
      applicationId,
      {
        ...options,
        requestId: randomUUID(),
        expectedPlanSha256: revised.planSha256,
      },
      "operator-1",
    );
    expect(fixture.schedules.filter((item) => item.enabled)).toHaveLength(1);
  });

  it("creates declared funnel schedules and pauses them when removed", async () => {
    setContract(
      ["install", "signup"],
      [{ key: "activation", steps: ["install", "signup"] }],
    );
    const scheduling = service();
    const preview = await scheduling.preview(applicationId, options);
    expect(preview.changes).toMatchObject([
      { event: "install", action: "create", funnelKey: null },
      { event: "signup", action: "create", funnelKey: null },
      { event: "install", action: "create", funnelKey: "activation" },
    ]);
    await scheduling.apply(
      applicationId,
      {
        ...options,
        requestId: randomUUID(),
        expectedPlanSha256: preview.planSha256,
      },
      "operator-1",
    );
    expect(fixture.schedules).toHaveLength(3);
    expect(
      fixture.schedules.find(
        (schedule) =>
          (schedule.template.input as { funnelKey?: string }).funnelKey ===
          "activation",
      )?.enabled,
    ).toBe(true);
    setContract(["install", "signup"]);
    const revised = await scheduling.preview(applicationId, options);
    expect(revised.changes.at(-1)).toMatchObject({
      action: "disable",
      funnelKey: null,
    });
    await expect(
      scheduling.apply(
        applicationId,
        {
          ...options,
          requestId: randomUUID(),
          expectedPlanSha256: preview.planSha256,
        },
        "operator-1",
      ),
    ).rejects.toThrow("preview again");
    await scheduling.apply(
      applicationId,
      {
        ...options,
        requestId: randomUUID(),
        expectedPlanSha256: revised.planSha256,
      },
      "operator-1",
    );
    expect(
      fixture.schedules.filter((schedule) => schedule.enabled),
    ).toHaveLength(2);
  });
});
