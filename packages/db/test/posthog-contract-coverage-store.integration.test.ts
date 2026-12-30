import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgresPosthogContractCoverageStore } from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("PostHog contract coverage PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_posthog_cov_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "73737373-7373-4737-8737-737373737373";
  const otherApplicationId = "74747474-7474-4747-8747-747474747474";
  const configuration = { publicHost: "coverage.example.test" };
  const capability = "measurement.collect.posthog";
  const schemaSha256 = "s".repeat(64);
  let sql: ReturnType<typeof postgres>;
  let store: PostgresPosthogContractCoverageStore;

  const insertRun = async (options: {
    completedAt: string;
    output: unknown;
    status?: string;
  }) => {
    const runId = randomUUID();
    await sql`INSERT INTO agent_runs
      (id, company_id, application_id, role, capability, status, input, output,
       idempotency_key, trace_id, requested_by_kind, requested_by_id, completed_at)
      VALUES
      (${runId}, ${companyId}, ${applicationId}, 'researcher', ${capability},
       ${options.status ?? "completed"}, '{}', ${sql.json(options.output as Parameters<typeof sql.json>[0])},
       ${`posthog-coverage-${runId}`}, ${randomUUID()}, 'human', 'operator-1',
       ${options.completedAt})`;
    return runId;
  };

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651991)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651991)");
    }
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'posthog-coverage-app', 'PostHog Coverage App', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'posthog-coverage-other', 'Other App', 'active', 1000000)`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES (${applicationId}, ${sql.json(configuration)})`;
    store = new PostgresPosthogContractCoverageStore(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("reads the application's configuration", async () => {
    await expect(store.getApplication(applicationId)).resolves.toEqual({
      configuration,
    });
  });

  it("returns a null configuration for an application with no configuration row", async () => {
    await expect(store.getApplication(otherApplicationId)).resolves.toEqual({
      configuration: null,
    });
  });

  it("returns null for an unknown application", async () => {
    await expect(
      store.getApplication("75757575-7575-4757-8757-757575757575"),
    ).resolves.toBeNull();
  });

  it("returns the latest completed run per requested event plus the latest catalog run, bounded by limit", async () => {
    await insertRun({
      completedAt: "2026-09-01T00:00:00.000Z",
      output: {
        eventSchemaSha256: schemaSha256,
        eventFiring: { event: "signup" },
      },
    });
    await insertRun({
      completedAt: "2026-09-03T00:00:00.000Z",
      output: {
        eventSchemaSha256: schemaSha256,
        eventFiring: { event: "signup" },
      },
    });
    await insertRun({
      completedAt: "2026-09-02T00:00:00.000Z",
      output: {
        eventSchemaSha256: schemaSha256,
        eventFiring: { event: "purchase" },
      },
    });
    await insertRun({
      completedAt: "2026-09-04T00:00:00.000Z",
      output: {
        eventSchemaSha256: schemaSha256,
        eventCoverage: { events: ["signup"] },
      },
    });
    // Excluded: different schema hash.
    await insertRun({
      completedAt: "2026-09-05T00:00:00.000Z",
      output: {
        eventSchemaSha256: "t".repeat(64),
        eventFiring: { event: "signup" },
      },
    });
    // Excluded: not completed.
    await insertRun({
      completedAt: "2026-09-05T00:00:00.000Z",
      output: {
        eventSchemaSha256: schemaSha256,
        eventFiring: { event: "signup" },
      },
      status: "failed",
    });
    // Excluded: event not among requested events, and no eventCoverage key.
    await insertRun({
      completedAt: "2026-09-06T00:00:00.000Z",
      output: {
        eventSchemaSha256: schemaSha256,
        eventFiring: { event: "unrequested" },
      },
    });

    const runs = await store.listCompletedRuns(
      applicationId,
      10,
      schemaSha256,
      ["signup", "purchase"],
    );

    expect(runs.map((run) => run.completedAt.toISOString())).toEqual([
      "2026-09-04T00:00:00.000Z",
      "2026-09-03T00:00:00.000Z",
      "2026-09-02T00:00:00.000Z",
    ]);
    expect(runs[0]?.output).toMatchObject({
      eventCoverage: { events: ["signup"] },
    });
    expect(runs[1]?.output).toMatchObject({ eventFiring: { event: "signup" } });
    expect(runs[2]?.output).toMatchObject({
      eventFiring: { event: "purchase" },
    });

    // Only the newest run per event is returned, so the superseded signup run
    // and the older one never appear.
    const ids = new Set(
      runs.map(
        (run) =>
          (
            run.output as {
              eventCoverage?: unknown;
              eventFiring?: { event: string };
            }
          ).eventFiring?.event ?? "catalog",
      ),
    );
    expect(ids.has("catalog")).toBe(true);
    expect(
      runs.some(
        (run) => run.completedAt.toISOString() === "2026-09-01T00:00:00.000Z",
      ),
    ).toBe(false);

    const limited = await store.listCompletedRuns(
      applicationId,
      1,
      schemaSha256,
      ["signup", "purchase"],
    );
    expect(limited).toHaveLength(1);
    expect(limited[0]?.completedAt.toISOString()).toBe(
      "2026-09-04T00:00:00.000Z",
    );
  });

  it("returns no runs for an application with none", async () => {
    await expect(
      store.listCompletedRuns(otherApplicationId, 10, schemaSha256, ["signup"]),
    ).resolves.toEqual([]);
  });
}
