import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EconomicsQuerySchema } from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { PostgresApplicationEconomicsStore } from "../src/application-economics-store.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("application economics PostgreSQL", () => {
    it("requires disposable DATABASE_URL and integration opt-in", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_economics_${randomBytes(6).toString("hex")}`;
  const companyId = randomUUID();
  let applicationId: string;
  let foreignApplicationId: string;
  const query = EconomicsQuerySchema.parse({
    from: "2026-10-01",
    to: "2026-10-03",
    provider: "apple-app-store-connect",
    currency: "USD",
  });
  let sql: ReturnType<typeof postgres>;
  let store: PostgresApplicationEconomicsStore;
  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA "${schema}"`);
    await sql.unsafe(`SET search_path TO "${schema}", public`);
    await sql`SELECT pg_advisory_lock(724651987)`;
    try {
      const directory = new URL("../migrations/", import.meta.url);
      await sql.unsafe(
        readdirSync(directory)
          .filter((name) => /^\d+.*\.sql$/.test(name))
          .sort()
          .map((name) => readFileSync(new URL(name, directory), "utf8"))
          .join("\n"),
      );
    } finally {
      await sql`SELECT pg_advisory_unlock(724651987)`;
    }
    await sql`INSERT INTO companies (id, slug, name, status) VALUES (${companyId}, 'economics', 'Economics', 'active')`;
    store = new PostgresApplicationEconomicsStore(sql);
  });
  beforeEach(async () => {
    applicationId = randomUUID();
    foreignApplicationId = randomUUID();
    for (const [id, slug] of [
      [applicationId, `economics-${applicationId}`],
      [foreignApplicationId, `foreign-${foreignApplicationId}`],
    ] as const) {
      await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros) VALUES (${id}, ${companyId}, ${slug}, ${slug}, 'active', 10000000)`;
    }
  });
  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await sql.end({ timeout: 5 });
  });

  async function proceeds(input: {
    app?: string;
    day: string;
    value: string;
    normalized?: string;
    currency?: string;
    seriesId?: string;
    artifactId?: string;
    observationId?: string;
    start?: string;
    end?: string;
  }) {
    const app = input.app ?? applicationId;
    const currency = input.currency;
    const provider = currency
      ? "google-play-cloud-storage"
      : "apple-app-store-connect";
    const dimensions = currency
      ? { store: "google_play", currency, transaction_type: "Charge" }
      : { store: "apple_app_store" };
    const definition = `${app}:${provider}:${currency ?? "USD"}`;
    const [existing] = await sql<
      { id: string }[]
    >`SELECT id FROM metric_series WHERE application_id = ${app} AND provider = ${provider} AND dimensions = ${sql.json(dimensions)}`;
    const series = existing?.id ?? input.seriesId ?? randomUUID();
    if (!existing) {
      const { createHash } = await import("node:crypto");
      await sql`INSERT INTO metric_series (application_id, id, company_id, provider, stream, metric, unit, dimensions, definition_sha256, trace_id, created_by_kind, created_by_id)
        VALUES (${app}, ${series}, ${companyId}, ${provider}, 'earnings', ${currency ? "store_proceeds" : "store_proceeds_usd"}, ${currency ? "currency" : "usd"}, ${sql.json(dimensions)}, ${createHash("sha256").update(definition).digest("hex")}, ${randomUUID()}, 'human', 'fixture')`;
    }
    const artifact = input.artifactId ?? randomUUID();
    const observation = input.observationId ?? randomUUID();
    await sql`INSERT INTO raw_artifacts (application_id, id, company_id, provider, stream, source_id, media_type, encoding, content, content_sha256, byte_size, collected_at, sensitivity, trace_id, created_by_kind, created_by_id)
      VALUES (${app}, ${artifact}, ${companyId}, ${provider}, 'earnings', ${artifact}, 'text/plain', 'utf8', '', ${"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}, 0, now(), 'internal', ${randomUUID()}, 'human', 'fixture')`;
    const start = input.start ?? `${input.day}T00:00:00Z`;
    const end =
      input.end ?? new Date(Date.parse(start) + 86400000).toISOString();
    await sql`INSERT INTO metric_observations (application_id, id, company_id, series_id, window_start, window_end, value, identity_coverage, attribution_confidence, raw_artifact_id, normalization_revision, normalized_at, fresh_until, trace_id, created_by_kind, created_by_id)
      VALUES (${app}, ${observation}, ${companyId}, ${series}, ${start}::text::timestamptz, ${end}::text::timestamptz, ${input.value}, 0, 0, ${artifact}, 'fixture-v1', ${input.normalized ?? "2026-10-04T00:00:00Z"}::text::timestamptz, '2099-01-01T00:00:00Z', ${randomUUID()}, 'human', 'fixture')`;
    return observation;
  }
  async function reservation(
    status: "settled" | "reserved" | "released",
    actual: string | null,
    occurred = "2026-10-01T12:00:00Z",
    app = applicationId,
  ) {
    const id = randomUUID();
    await sql`INSERT INTO budget_reservations (application_id, id, idempotency_key, request_sha256, agent_run_id, agent_id, tool_id, billing_month, estimated_cost_micros, actual_cost_micros, status, occurred_at)
      VALUES (${app}, ${id}, ${id}, ${"a".repeat(64)}, ${randomUUID()}, 'fixture', 'fixture.tool', '2026-10', 2000000, ${actual}, ${status}, ${occurred})`;
    return id;
  }

  it("returns missing rather than zero, validates scope and query before SQL", async () => {
    expect((await store.report(applicationId, query))?.revenue).toMatchObject({
      status: "missing",
      observedMicros: null,
    });
    expect(await store.report(randomUUID(), query)).toBeNull();
    await expect(store.report("", query)).rejects.toThrow();
    await expect(
      store.report(applicationId, { ...query, to: query.from }),
    ).rejects.toThrow();
  });
  it("reconciles immutable recollections, refunds and ledger actuals without foreign or boundary costs", async () => {
    await proceeds({
      day: "2026-10-01",
      value: "100",
      normalized: "2026-10-03T00:00:00Z",
    });
    const first = await proceeds({ day: "2026-10-01", value: "10.000001" });
    const second = await proceeds({ day: "2026-10-02", value: "-2.000002" });
    const [shared] = await sql<
      { series_id: string; raw_artifact_id: string }[]
    >`SELECT series_id, raw_artifact_id FROM metric_observations WHERE application_id = ${applicationId} AND id = ${first}`;
    expect(shared).toBeDefined();
    if (!shared)
      throw new Error(
        "Missing source fixture for cross-application identity collision",
      );
    await proceeds({
      app: foreignApplicationId,
      day: "2026-10-01",
      value: "99999",
      seriesId: shared.series_id,
      artifactId: shared.raw_artifact_id,
      observationId: first,
    });
    await proceeds({ day: "2026-10-03", value: "8888" });
    const cost = await reservation("settled", "3000000");
    await reservation("released", null);
    await reservation("settled", "9000000", "2026-10-03T00:00:00Z");
    await reservation(
      "settled",
      "9999999",
      "2026-10-01T12:00:00Z",
      foreignApplicationId,
    );
    const before = await sql`SELECT count(*) FROM metric_observations`;
    const result = await store.report(applicationId, query);
    expect(result?.revenue).toMatchObject({
      status: "covered",
      observedMicros: "7999999",
      supersededCount: 1,
    });
    expect(result?.revenue.observations.map((row) => row.id)).toEqual([
      first,
      second,
    ]);
    expect(result?.costs).toMatchObject({
      settledMicros: "3000000",
      unresolvedCount: 0,
      releasedCount: 1,
    });
    expect(result?.costs.reservationIds).toContain(cost);
    expect(result?.observedContributionMicros).toBe("4999999");
    expect(await sql`SELECT count(*) FROM metric_observations`).toEqual(before);
    expect(
      (await store.report(foreignApplicationId, query))?.revenue.observedMicros,
    ).toBe("99999000000");
  });
  it("isolates explicit Google currencies, keeps held cost uncertainty visible", async () => {
    await proceeds({ day: "2026-10-01", value: "4", currency: "EUR" });
    await proceeds({ day: "2026-10-01", value: "77", currency: "USD" });
    await reservation("reserved", null);
    const result = await store.report(applicationId, {
      ...query,
      provider: "google-play-cloud-storage",
      currency: "EUR",
      to: "2026-10-02",
    });
    expect(result?.revenue.observedMicros).toBe("4000000");
    expect(result?.costs).toMatchObject({
      unresolvedCount: 1,
      reservedMicros: "2000000",
    });
    expect(result?.observedContributionMicros).toBeNull();
  });
  it("refuses conflicting latest timestamps rather than choosing by UUID", async () => {
    await proceeds({ day: "2026-10-01", value: "10" });
    await proceeds({ day: "2026-10-01", value: "8" });
    const result = await store.report(applicationId, query);
    expect(result?.revenue.issues).toContain("conflicting_latest_revision");
    expect(result?.revenue.observedMicros).toBeNull();
  });

  it("preserves microsecond revision order and rejects fractional UTC day boundaries", async () => {
    await proceeds({
      day: "2026-10-01",
      value: "3",
      normalized: "2026-10-04T00:00:00.000001Z",
    });
    const latest = await proceeds({
      day: "2026-10-01",
      value: "9",
      normalized: "2026-10-04T00:00:00.000002Z",
    });
    const revisions = await sql<
      { exact: string }[]
    >`SELECT to_char(normalized_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS exact FROM metric_observations WHERE application_id = ${applicationId} ORDER BY normalized_at`;
    expect(revisions.map((row) => row.exact)).toEqual([
      "2026-10-04T00:00:00.000001Z",
      "2026-10-04T00:00:00.000002Z",
    ]);
    const result = await store.report(applicationId, {
      ...query,
      to: "2026-10-02",
    });
    expect(result?.revenue.issues).toEqual([]);
    expect(result?.revenue).toMatchObject({
      status: "covered",
      observedMicros: "9000000",
    });
    expect(result?.revenue.observations[0]).toMatchObject({
      id: latest,
      normalizedAt: "2026-10-04T00:00:00.000002Z",
    });
    await proceeds({
      app: foreignApplicationId,
      day: "2026-10-01",
      value: "4",
      start: "2026-10-01T00:00:00.000001Z",
      end: "2026-10-02T00:00:00.000001Z",
    });
    const invalid = await store.report(foreignApplicationId, query);
    expect(invalid?.revenue.issues).toContain(
      "non_daily_or_overlapping_window",
    );
    expect(invalid?.revenue.observedMicros).toBeNull();
  });

  it("withholds source and cost totals when either raw row bound is exceeded", async () => {
    const app = randomUUID();
    await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros) VALUES (${app}, ${companyId}, 'bounded-economics', 'Bounded', 'active', 10000000)`;
    await proceeds({ app, day: "2026-10-01", value: "1" });
    await sql`INSERT INTO metric_observations (application_id, id, company_id, series_id, window_start, window_end, value, identity_coverage, attribution_confidence, raw_artifact_id, normalization_revision, normalized_at, fresh_until, trace_id, created_by_kind, created_by_id)
      SELECT o.application_id, gen_random_uuid(), o.company_id, o.series_id, o.window_start, o.window_end, o.value, 0, 0, o.raw_artifact_id, 'bound-' || n, o.normalized_at, o.fresh_until, gen_random_uuid(), 'human', 'fixture'
      FROM metric_observations o CROSS JOIN generate_series(1, 10000) n WHERE o.application_id = ${app}`;
    await sql`INSERT INTO budget_reservations (application_id, id, idempotency_key, request_sha256, agent_run_id, agent_id, tool_id, billing_month, estimated_cost_micros, actual_cost_micros, status, occurred_at)
      SELECT ${app}, gen_random_uuid(), 'bound-' || n, ${"a".repeat(64)}, gen_random_uuid(), 'fixture', 'fixture.tool', '2026-10', 1, 1, 'settled', '2026-10-01T12:00:00Z' FROM generate_series(1, 10001) n`;
    const result = await store.report(app, query);
    expect(result?.revenue.issues).toContain("observation_limit_exceeded");
    expect(result?.revenue.observedMicros).toBeNull();
    expect(result?.costs).toMatchObject({
      truncated: true,
      settledMicros: null,
      reservedMicros: null,
    });
    expect(result?.observedContributionMicros).toBeNull();
  });
}
