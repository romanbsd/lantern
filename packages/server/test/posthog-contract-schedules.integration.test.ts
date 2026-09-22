import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PostgresScheduleStore, RunScheduleConflictError } from "@lantern/db";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { PosthogContractScheduleService } from "../src/posthog-contract-schedules.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("PostHog contract schedules PostgreSQL integration", () => {
    it("requires integration database configuration", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_posthog_schedules_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "51515151-5151-4151-8151-515151515151";
  const otherApplicationId = "52525252-5252-4252-8252-525252525252";
  const connectionId = "53535353-5353-4353-8353-535353535353";
  const otherConnectionId = "54545454-5454-4454-8454-545454545454";
  const events = ["onboarding_completed", "session_started"];
  const eventSchema = { version: "spore-v1", events };
  const options = {
    connectionId,
    lookbackDays: 28,
    freshnessHours: 48,
    consentCaveat: "Consented aggregate product events only.",
    coverageCaveat: "Some users cannot be observed.",
  };
  let sql: ReturnType<typeof postgres>;
  let service: PosthogContractScheduleService;
  const audit = vi.fn(async () => {});
  const logger = { info: vi.fn() };

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'posthog-schedule-spore', 'Spore', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'posthog-schedule-other', 'Other', 'active', 1000000)`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES
      (${applicationId}, ${sql.json({ productSummary: "Spore", analytics: { posthogEventSchema: eventSchema } })}),
      (${otherApplicationId}, ${sql.json({ productSummary: "Other", analytics: { posthogEventSchema: eventSchema } })})`;
    for (const [id, appId] of [
      [connectionId, applicationId],
      [otherConnectionId, otherApplicationId],
    ]) {
      await sql`INSERT INTO integration_connections
        (id, company_id, application_id, scope, provider, display_name,
         capabilities, secret_ref, granted_scopes, account_identity,
         manifest_revision, created_by)
        VALUES
        (${id}, ${companyId}, ${appId}, 'application', 'posthog', 'PostHog',
         ${sql.json(["measurement.collect.posthog"])}, 'LANTERN_POSTHOG_API_KEY_JSON',
         ${sql.json(["query:read", "project:read", "event_definition:read"])},
         '12345', '1', 'operator-1')`;
    }
    service = new PosthogContractScheduleService(
      sql,
      audit,
      logger as never,
      () => new Date("2026-09-22T00:00:00.000Z"),
    );
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("atomically activates, replays, and reconciles only managed schedules", async () => {
    const initial = await service.preview(applicationId, options);
    expect(initial.changes).toEqual([
      expect.objectContaining({ event: events[0], action: "create" }),
      expect.objectContaining({ event: events[1], action: "create" }),
    ]);
    const input = {
      ...options,
      requestId: randomUUID(),
      expectedPlanSha256: initial.planSha256,
    };
    const applied = await service.apply(applicationId, input, "operator-1");
    expect(applied.scheduleIds).toHaveLength(2);
    const store = new PostgresScheduleStore(sql);
    const installed = await store.list(applicationId);
    expect(installed).toHaveLength(2);
    expect(installed.every((schedule) => schedule.enabled)).toBe(true);
    expect(
      installed.every(
        (schedule) => schedule.createdBy === "lantern-posthog-contract",
      ),
    ).toBe(true);
    expect(installed.map((schedule) => schedule.template.input)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: events[0], connectionId }),
        expect.objectContaining({ event: events[1], connectionId }),
      ]),
    );
    const replay = await service.apply(applicationId, input, "operator-1");
    expect(
      replay.preview.changes.every((item) => item.action === "unchanged"),
    ).toBe(true);
    expect((await store.list(applicationId)).map((item) => item.id)).toEqual(
      installed.map((item) => item.id),
    );

    await sql`UPDATE application_configurations
      SET configuration = ${sql.json({ productSummary: "Spore", analytics: { posthogEventSchema: { version: "spore-v2", events: [events[0], "purchase_completed"], funnels: [{ key: "activation", steps: [events[0], "purchase_completed"] }] } } })}
      WHERE application_id = ${applicationId}`;
    await expect(
      service.apply(applicationId, input, "operator-1"),
    ).rejects.toBeInstanceOf(RunScheduleConflictError);
    const revised = await service.preview(applicationId, options);
    expect(revised.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: "purchase_completed",
          action: "create",
        }),
        expect.objectContaining({ funnelKey: "activation", action: "create" }),
        expect.objectContaining({ event: null, action: "disable" }),
      ]),
    );
    await service.apply(
      applicationId,
      {
        ...options,
        requestId: randomUUID(),
        expectedPlanSha256: revised.planSha256,
      },
      "operator-1",
    );
    const reconciled = await store.list(applicationId);
    expect(reconciled).toHaveLength(4);
    expect(
      reconciled.find(
        (schedule) =>
          (schedule.template.input as { funnelKey?: string }).funnelKey ===
          "activation",
      )?.template.input,
    ).toMatchObject({
      event: events[0],
      funnelSteps: ["purchase_completed"],
    });
    expect(
      reconciled.find(
        (schedule) =>
          (schedule.template.input as { event?: string }).event === events[1],
      )?.enabled,
    ).toBe(false);
    expect(reconciled.filter((schedule) => schedule.enabled)).toHaveLength(3);
    expect(
      (
        await store.claimDue(
          new Date("2026-09-23T06:00:00Z"),
          "worker",
          60_000,
          100,
        )
      ).map((occurrence) => occurrence.scheduleId),
    ).toHaveLength(3);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "posthog.contract_schedules.reconciled",
        applicationId,
        actor: { kind: "human", id: "operator-1" },
      }),
    );
  });

  it("refuses another application's connection without changing schedules", async () => {
    const before = await new PostgresScheduleStore(sql).list(applicationId);
    await expect(
      service.preview(applicationId, {
        ...options,
        connectionId: otherConnectionId,
      }),
    ).rejects.toThrow();
    expect(await new PostgresScheduleStore(sql).list(applicationId)).toEqual(
      before,
    );
  });
}
