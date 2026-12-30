import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "@lantern/observability";
import {
  PostgresDashboardStore,
  PostgresPlayListingObservationPlanStore,
} from "@lantern/db";
import {
  ApplicationConfigurationSchema,
  playListingReportingTimezone,
} from "@lantern/contracts";
import { createPlayListingMetricsService } from "../src/play-listing-metrics-service.js";
const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("Play listing metrics PostgreSQL", () => {
    it("requires DATABASE_URL", () => expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_play_csv_${randomBytes(6).toString("hex")}`;
  const applicationId = randomUUID();
  const otherId = randomUUID();
  const intentApplicationId = randomUUID();
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const csv =
    'Date,"Unique user install clicks (Per interval, Daily): All countries / regions",Notes\n2026-10-30,1,\n2026-11-01,2,\n';
  let sql: ReturnType<typeof postgres>;
  const logger = createLogger({ service: "play-csv-test", level: "silent" });
  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA "${schema}"`);
    await sql.unsafe(`SET search_path TO "${schema}", public`);
    await sql`SELECT pg_advisory_lock(724651987)`;
    try {
      const dir = new URL("../../db/migrations/", import.meta.url);
      await sql.unsafe(
        readdirSync(dir)
          .filter((n) => /^\d+.*\.sql$/.test(n))
          .sort()
          .map((n) => readFileSync(new URL(n, dir), "utf8"))
          .join("\n"),
      );
    } finally {
      await sql`SELECT pg_advisory_unlock(724651987)`;
    }
    const config = ApplicationConfigurationSchema.parse({
      productSummary: "Grow journal",
      stores: { googlePlayPackage: "com.example.mycologist" },
    });
    for (const id of [applicationId, otherId, intentApplicationId]) {
      await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros) VALUES (${id},${companyId},${id},'CSV fixture','active',1000000)`;
      await sql`INSERT INTO application_configurations(application_id,configuration) VALUES (${id},${sql.json(config)})`;
    }
  }, 120000);
  afterAll(async () => {
    {
      await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
      await sql.end({ timeout: 5 });
    }
  });
  const inputFor = async (content = csv) => {
    const service = createPlayListingMetricsService(sql, logger);
    const preview = await service.preview(applicationId, { csv: content });
    return {
      service,
      input: {
        csv: content,
        requestId: randomUUID(),
        expectedPackageName: preview.packageName,
        previewSha256: preview.previewSha256,
        scopeConfirmed: true,
      },
    };
  };
  describe("Play listing metrics PostgreSQL", () => {
    it("prepares one plan from three separately imported and package-attested CSV artifacts", async () => {
      const service = createPlayListingMetricsService(sql, logger);
      const day = new Intl.DateTimeFormat("en-CA", {
        timeZone: playListingReportingTimezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(Date.now() - 86_400_000));
      const reports = [
        `Date,"Visitors (installs) (Per interval, Daily): All countries / regions",Notes\n${day},100,\n`,
        `Date,"Unique user install clicks (Per interval, Daily): All countries / regions",Notes\n${day},20,\n`,
        `Date,Install click-through rate (Daily): All countries / regions,Notes\n${day},20%,\n`,
      ];
      const receipts = [];
      for (const content of reports) {
        const preview = await service.preview(intentApplicationId, {
          csv: content,
        });
        receipts.push(
          await service.import(
            intentApplicationId,
            {
              csv: content,
              requestId: randomUUID(),
              expectedPackageName: preview.packageName,
              previewSha256: preview.previewSha256,
              scopeConfirmed: true,
            },
            "staff:test",
          ),
        );
      }
      const audits = await sql<
        Array<{ request_id: string | null; metadata: Record<string, unknown> }>
      >`
        SELECT request_id, metadata FROM audit_events
         WHERE application_id=${intentApplicationId}
           AND event_type='measurement.play_listing_csv.imported'
         ORDER BY occurred_at
      `;
      expect(audits).toHaveLength(3);
      for (const receipt of receipts)
        expect(
          audits.some(
            (item) =>
              item.request_id !== null &&
              item.metadata.artifactId === receipt.artifactId &&
              item.metadata.csvSha256 === receipt.csvSha256 &&
              item.metadata.packageName === "com.example.mycologist" &&
              item.metadata.scopeAttestation ===
                "operator_declared_unfiltered_application",
          ),
        ).toBe(true);
      const store = new PostgresPlayListingObservationPlanStore(sql);
      const pending = await store.read(intentApplicationId);
      expect(pending).toMatchObject({
        plan: { reportingDay: day },
        evidenceId: null,
        notReadyReasons: ["draft_not_yet_prepared"],
      });
      const prepared = await store.prepare(intentApplicationId);
      expect(prepared).toMatchObject({
        evidenceId: expect.any(String),
        plan: { reportingDay: day },
        notReadyReasons: [],
      });
      expect(
        new Set(prepared.plan?.metrics.map((metric) => metric.artifactId)).size,
      ).toBe(3);
      expect(
        prepared.plan?.metrics.map((metric) => metric.artifactId).sort(),
      ).toEqual(receipts.map((receipt) => receipt.artifactId).sort());
      expect((await store.read(intentApplicationId)).evidenceId).toBe(
        prepared.evidenceId,
      );
      const correctedCsv = reports[2]!.replace("20%", "25%");
      const correctedPreview = await service.preview(intentApplicationId, {
        csv: correctedCsv,
      });
      const correctedReceipt = await service.import(
        intentApplicationId,
        {
          csv: correctedCsv,
          requestId: randomUUID(),
          expectedPackageName: correctedPreview.packageName,
          previewSha256: correctedPreview.previewSha256,
          scopeConfirmed: true,
        },
        "staff:test",
      );
      const correctedClicksCsv = reports[1]!.replace(
        `${day},20,`,
        `${day},25,`,
      );
      const correctedClicksPreview = await service.preview(
        intentApplicationId,
        {
          csv: correctedClicksCsv,
        },
      );
      await service.import(
        intentApplicationId,
        {
          csv: correctedClicksCsv,
          requestId: randomUUID(),
          expectedPackageName: correctedClicksPreview.packageName,
          previewSha256: correctedClicksPreview.previewSha256,
          scopeConfirmed: true,
        },
        "staff:test",
      );
      expect(await store.read(intentApplicationId)).toMatchObject({
        evidenceId: null,
        notReadyReasons: ["draft_not_yet_prepared"],
      });
      const corrected = await store.prepare(intentApplicationId);
      expect(corrected.evidenceId).not.toBe(prepared.evidenceId);
      expect(
        corrected.plan?.metrics.find(
          (metric) =>
            metric.metric === "store_listing_install_click_through_rate",
        ),
      ).toMatchObject({
        value: "0.25",
        artifactId: correctedReceipt.artifactId,
      });
    });

    it("persists exact evidence, distinct observations, one transactional audit and a reloadable receipt", async () => {
      const { service, input } = await inputFor();
      const receipt = await service.import(applicationId, input, "staff:test");
      expect(
        (await service.import(applicationId, input, "staff:test")).replayed,
      ).toBe(true);
      const [artifact] =
        await sql`SELECT content,content_sha256 FROM raw_artifacts WHERE application_id=${applicationId} AND id=${receipt.artifactId}`;
      expect(artifact?.content).toBe(csv);
      expect(artifact?.content_sha256).toBe(receipt.csvSha256);
      const observations = await sql<
        {
          metric: string;
          value: string;
          window_start: Date;
          window_end: Date;
        }[]
      >`SELECT series.metric,obs.value::text,obs.window_start,obs.window_end FROM metric_observations obs JOIN metric_series series ON series.application_id=obs.application_id AND series.id=obs.series_id WHERE obs.application_id=${applicationId} AND obs.raw_artifact_id=${receipt.artifactId} ORDER BY obs.window_start`;
      expect(observations.map((r) => r.metric)).toEqual([
        "store_listing_unique_user_install_clicks",
        "store_listing_unique_user_install_clicks",
      ]);
      expect(
        observations[1]!.window_end.getTime() -
          observations[1]!.window_start.getTime(),
      ).toBe(25 * 3600000);
      expect(
        (
          await sql`SELECT id FROM audit_events WHERE application_id=${applicationId} AND request_id=${input.requestId}`
        ).length,
      ).toBe(1);
      const dashboard = await new PostgresDashboardStore(
        sql,
      ).applicationMeasurement(applicationId);
      expect(dashboard?.playListingCsvImport?.artifactId).toBe(
        receipt.artifactId,
      );
      expect(
        (
          await sql`SELECT id FROM metric_series WHERE application_id=${applicationId} AND metric='store_listing_conversion_rate'`
        ).length,
      ).toBe(0);
      await expect(
        service.import(otherId, input, "staff:test"),
      ).rejects.toThrow("preview again");
      const changed = await inputFor(csv.replace(",1,", ",3,"));
      await expect(
        service.import(
          applicationId,
          { ...changed.input, requestId: input.requestId },
          "staff:test",
        ),
      ).rejects.toThrow("different content or scope");
    });
    it("rolls back evidence, observations and cursor when audit cannot persist", async () => {
      const { service, input } = await inputFor(csv.replace(",1,", ",4,"));
      const [before] =
        await sql`SELECT count(*)::int AS count FROM raw_artifacts WHERE application_id=${applicationId}`;
      await sql.unsafe(
        `CREATE FUNCTION reject_play_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit blocked'; END $$; CREATE TRIGGER reject_play_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_play_audit()`,
      );
      try {
        await expect(
          service.import(applicationId, input, "staff:test"),
        ).rejects.toThrow("audit blocked");
      } finally {
        await sql.unsafe(
          "DROP TRIGGER reject_play_audit ON audit_events; DROP FUNCTION reject_play_audit()",
        );
      }
      const [after] =
        await sql`SELECT count(*)::int AS count FROM raw_artifacts WHERE application_id=${applicationId}`;
      expect(after!.count).toBe(before!.count);
      expect(
        (
          await sql`SELECT id FROM audit_events WHERE request_id=${input.requestId}`
        ).length,
      ).toBe(0);
    });
    it("concurrent identical logical requests produce one artifact and audit", async () => {
      const { service, input } = await inputFor(csv.replace(",1,", ",5,"));
      const results = await Promise.all([
        service.import(applicationId, input, "staff:test"),
        service.import(applicationId, input, "staff:test"),
      ]);
      expect(results[0].artifactId).toBe(results[1].artifactId);
      expect(
        (
          await sql`SELECT id FROM audit_events WHERE request_id=${input.requestId}`
        ).length,
      ).toBe(1);
      expect(
        (
          await sql`SELECT id FROM metric_observations WHERE application_id=${applicationId} AND raw_artifact_id=${results[0]!.artifactId}`
        ).length,
      ).toBe(2);
    });
  });
}
