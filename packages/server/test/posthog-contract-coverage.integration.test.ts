import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  canonicalSha256,
  PostgresPosthogContractCoverageStore,
} from "@lantern/db";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { PosthogContractCoverageService } from "../src/posthog-contract-coverage-service.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("PostHog contract coverage PostgreSQL integration", () => {
    it("requires integration database configuration", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_posthog_contract_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "61616161-6161-4161-8161-616161616161";
  const otherApplicationId = "62626262-6262-4262-8262-626262626262";
  const eventSchema = {
    version: "spore-events-v1",
    events: ["onboarding_completed", "session_started"],
  };
  const eventSchemaSha256 = canonicalSha256(eventSchema);
  let sql: ReturnType<typeof postgres>;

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
      (${applicationId}, ${companyId}, 'posthog-contract-spore', 'Spore', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'posthog-contract-other', 'Other', 'active', 1000000)`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES (${applicationId}, ${sql.json({ productSummary: "Spore", analytics: { posthogEventSchema: eventSchema } })}),
             (${otherApplicationId}, '{}')`;
    for (const [index, event] of eventSchema.events.entries()) {
      await sql`INSERT INTO agent_runs
        (id, company_id, application_id, role, capability, status, input, output,
         idempotency_key, trace_id, requested_by_kind, requested_by_id,
         started_at, completed_at)
        VALUES
        (${index ? "72717171-7171-4171-8171-717171717171" : "71717171-7171-4171-8171-717171717171"},
         ${companyId}, ${applicationId}, 'analytics-collector', 'measurement.collect.posthog',
         'completed', ${sql.json({ freshnessHours: 48 })},
         ${sql.json({
           eventSchemaSha256,
           eventCoverage: {
             status: "complete",
             observedEvents: eventSchema.events,
             unseenEvents: [],
           },
           eventFiring: {
             event,
             startDate: "2026-09-18",
             endDate: "2026-09-20",
             expectedDays: 3,
             measuredDays: 3,
             positiveDays: 1,
             totalCount: "7",
             status: "observed",
             windowComplete: true,
           },
         })},
         ${`posthog-contract-${String(index)}`}, '74747474-7474-4474-8474-747474747474',
         'human', 'operator', '2026-09-21T07:00:00Z',
         ${index ? "2026-09-21T06:00:00Z" : "2026-09-21T07:00:00Z"})`;
    }
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("derives full coverage from scoped persisted runs and excludes another application", async () => {
    const store = new PostgresPosthogContractCoverageStore(sql);
    const service = new PosthogContractCoverageService(
      store,
      () => new Date("2026-09-21T08:00:00Z"),
    );
    expect(await service.get(applicationId)).toMatchObject({
      status: "covered",
      events: [
        { event: "onboarding_completed", firing: "observed" },
        { event: "session_started", firing: "observed" },
      ],
    });
    expect(
      await store.listCompletedRuns(
        otherApplicationId,
        501,
        eventSchemaSha256,
        eventSchema.events,
      ),
    ).toEqual([]);
    await expect(service.get(otherApplicationId)).rejects.toThrow(
      "no valid PostHog event contract",
    );
  });

  it("finds the latest run for each event despite more than 500 newer runs for one event", async () => {
    const repeatedOutput = {
      eventSchemaSha256,
      eventFiring: {
        event: eventSchema.events[0],
        startDate: "2026-09-18",
        endDate: "2026-09-20",
        expectedDays: 3,
        measuredDays: 3,
        positiveDays: 1,
        totalCount: "7",
        status: "observed",
        windowComplete: true,
      },
    };
    await sql`INSERT INTO agent_runs
      (id, company_id, application_id, role, capability, status, input, output,
       idempotency_key, trace_id, requested_by_kind, requested_by_id,
       started_at, completed_at)
      SELECT gen_random_uuid(), ${companyId}, ${applicationId},
        'analytics-collector', 'measurement.collect.posthog', 'completed',
        ${sql.json({ freshnessHours: 48 })}, ${sql.json(repeatedOutput)},
        'posthog-noise-' || n::text, gen_random_uuid(), 'service', 'test',
        '2026-09-21T07:20:00Z'::timestamptz,
        '2026-09-21T07:30:00Z'::timestamptz
      FROM generate_series(1, 600) AS n`;
    const service = new PosthogContractCoverageService(
      new PostgresPosthogContractCoverageStore(sql),
      () => new Date("2026-09-21T08:00:00Z"),
    );
    expect(await service.get(applicationId)).toMatchObject({
      status: "covered",
      truncated: false,
      events: [
        { event: "onboarding_completed", firing: "observed" },
        { event: "session_started", firing: "observed" },
      ],
    });
  });
}
