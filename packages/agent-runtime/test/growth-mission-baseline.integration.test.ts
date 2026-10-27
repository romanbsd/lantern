import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import type { DatabaseClient } from "@lantern/db";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { loadGrowthMissionConversionBaseline } from "../src/growth-mission-experiment.js";

const url = databaseUrlForTests();
const describePostgres = url ? describe : describe.skip;

describePostgres("mission baseline population PostgreSQL query", () => {
  it("rejects segmented, wrong-unit, future, stale and foreign rows, accepting only an exact usable total", async () => {
    if (!url) throw new Error("Disposable integration database required");
    const sql = postgres(url, { max: 1, prepare: false });
    const db = { sql } as DatabaseClient;
    const app = randomUUID();
    try {
      // Connection-local tables exercise the production selection SQL, not store writes or migrations.
      await sql`CREATE TEMP TABLE metric_series (
        id uuid, application_id uuid, provider text, metric text, unit text, dimensions jsonb)`;
      await sql`CREATE TEMP TABLE metric_observations (
        id uuid, application_id uuid, series_id uuid, value numeric,
        fresh_until timestamptz, window_end timestamptz, normalized_at timestamptz)`;
      const seed = async (
        options: {
          dimensions?: object;
          unit?: string;
          future?: boolean;
          stale?: boolean;
          foreign?: boolean;
          value?: number;
        } = {},
      ) => {
        const series = randomUUID();
        const id = randomUUID();
        const applicationId = options.foreign ? randomUUID() : app;
        await sql`INSERT INTO metric_series VALUES (${series}, ${applicationId},
          'google-play-cloud-storage', 'store_listing_conversion_rate', ${options.unit ?? "ratio"},
          ${sql.json(options.dimensions ?? { store: "google_play" })})`;
        await sql`INSERT INTO metric_observations VALUES (${id}, ${applicationId}, ${series}, ${options.value ?? 0.2},
          now() + ${options.stale ? "-1 hour" : "1 hour"}::interval,
          now() + ${options.future ? "1 hour" : "-1 hour"}::interval, now())`;
        return id;
      };
      for (const options of [
        { dimensions: { store: "google_play", country: "US" } },
        { unit: "count" },
        { future: true },
        { stale: true },
        { foreign: true },
      ]) {
        await seed(options);
        expect(await loadGrowthMissionConversionBaseline(db, app)).toBeNull();
      }
      const id = await seed();
      expect(await loadGrowthMissionConversionBaseline(db, app)).toMatchObject({
        id,
        value: "0.2",
      });
      // A second eligible population must not be selected arbitrarily.
      await seed();
      expect(await loadGrowthMissionConversionBaseline(db, app)).toBeNull();
    } finally {
      await sql.end({ timeout: 5 });
    }
  });
});
