import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  PostgresApplicationStore,
  PostgresIntegrationConnectionStore,
  PostgresRunStore,
} from "@lantern/db";
import {
  Ga4CollectionInputSchema,
  SearchConsoleCollectionInputSchema,
  IntegrationConnectionInputSchema,
  GooglePlayListingCollectionInputSchema,
  AppleStoreListingCollectionInputSchema,
  ApplicationConfigurationSchema,
} from "@lantern/contracts";
import { createLogger } from "@lantern/observability";
import { AgentRunCoordinator, PgBossAgentTransport } from "../src/index.js";
import { CollectionQueueService } from "../../server/src/collection-queue-service.js";
import { databaseUrlForTests } from "../../../test-support/database-url.js";

const url = databaseUrlForTests();
if (!url)
  describe.skip("measurement queue admission PostgreSQL", () => {
    it("requires the disposable integration database", () =>
      expect(url).toBeUndefined());
  });
else {
  const suffix = randomBytes(5).toString("hex");
  const schema = `measurement_queue_${suffix}`,
    queueSchema = `measurement_boss_${suffix}`;
  const app = "7abcdef1-abcd-4abc-8abc-abcdefabcdef",
    other = "72222222-2222-4222-8222-222222222222";
  let sql: ReturnType<typeof postgres>, transport: PgBossAgentTransport;
  let closeDatabase: (() => Promise<void>) | undefined;
  let stopTransport: (() => Promise<void>) | undefined;
  let connections: PostgresIntegrationConnectionStore,
    coordinator: AgentRunCoordinator;
  const audit = vi.fn(async () => {});
  let ga4Id: string,
    gscId: string,
    otherGa4Id: string,
    playId: string,
    appleId: string;
  const apple = () =>
    AppleStoreListingCollectionInputSchema.parse({
      connectionId: appleId,
      expectedAccountIdentity: "apps/123456789",
      platform: "IOS",
    });
  const play = () =>
    GooglePlayListingCollectionInputSchema.parse({
      connectionId: playId,
      expectedAccountIdentity: "applications/com.example.queue",
      includeScreenshots: true,
    });
  const ga4 = (connectionId = ga4Id) =>
    Ga4CollectionInputSchema.parse({
      connectionId,
      stream: "traffic",
      metrics: ["sessions"],
      identityCoverage: 0.5,
      attributionConfidence: 0.5,
      consentCaveat: "consented",
      coverageCaveat: "incomplete",
    });
  const gsc = () =>
    SearchConsoleCollectionInputSchema.parse({
      connectionId: gscId,
      stream: "pages",
      expectedSiteUrl: "https://example.test/",
      metrics: ["clicks"],
      coverageConfidence: 0.5,
      attributionConfidence: 0.5,
      privacyCaveat: "aggregate",
      coverageCaveat: "top rows",
    });
  const service = () =>
    new CollectionQueueService(
      new PostgresApplicationStore(sql),
      connections,
      coordinator,
      audit,
    );
  beforeAll(async () => {
    const setup = postgres(url, { max: 1 });
    try {
      await setup.unsafe(`CREATE SCHEMA "${schema}"`);
      await setup.unsafe(`SET search_path TO "${schema}",public`);
      await setup`SELECT pg_advisory_lock(724651987)`;
      try {
        const directory = new URL("../../db/migrations/", import.meta.url);
        await setup.unsafe(
          readdirSync(directory)
            .filter((n) => /^\d+.*\.sql$/.test(n))
            .sort()
            .map((n) => readFileSync(new URL(n, directory), "utf8"))
            .join("\n"),
        );
      } finally {
        await setup`SELECT pg_advisory_unlock(724651987)`;
      }
    } finally {
      await setup.end();
    }
    sql = postgres(url, {
      max: 3,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    closeDatabase = async () => {
      try {
        await sql.unsafe(`DROP SCHEMA IF EXISTS "${queueSchema}" CASCADE`);
        await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await sql.end();
      }
    };
    await sql`INSERT INTO applications (id,company_id,slug,name,status,default_monthly_budget_micros) VALUES
      (${app},'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','queue-primary','Queue primary','active',1000000),
      (${other},'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','queue-other','Queue other','active',1000000)`;
    connections = new PostgresIntegrationConnectionStore(sql);
    await sql`INSERT INTO application_controls (application_id) VALUES (${app})`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES (${app}, ${sql.json(
        ApplicationConfigurationSchema.parse({
          productSummary: "Queue fixture",
          stores: {
            googlePlayPackage: "com.example.queue",
            appleAppId: "123456789",
          },
        }),
      )})`;
    const playConnection = await connections.create(
      app,
      IntegrationConnectionInputSchema.parse({
        scope: "application",
        provider: "google-play-mcp",
        displayName: "Play fixture",
        capabilities: ["store_listing.collect.google_play"],
        secretRef: "FIXTURE_UNUSED_KEY",
        grantedScopes: ["https://www.googleapis.com/auth/androidpublisher"],
        accountIdentity: "applications/com.example.queue",
        manifestRevision: "fixture-1",
      }),
      "fixture",
    );
    playId = playConnection.id;
    await connections.setEnabled(app, playId, true);
    const appleConnection = await connections.create(
      app,
      IntegrationConnectionInputSchema.parse({
        scope: "application",
        provider: "apple-app-store-connect",
        displayName: "Apple fixture",
        capabilities: ["store_listing.collect.apple"],
        secretRef: "FIXTURE_UNUSED_KEY",
        grantedScopes: ["appstoreconnect.app_metadata.read"],
        accountIdentity: "apps/123456789",
        manifestRevision: "apple-store-listings-v1",
      }),
      "fixture",
    );
    appleId = appleConnection.id;
    await connections.setEnabled(app, appleId, true);
    for (const [applicationId, provider] of [
      [app, "ga4"],
      [app, "gsc"],
      [other, "ga4"],
    ] as const) {
      const c = await connections.create(
        applicationId,
        IntegrationConnectionInputSchema.parse({
          scope: "application",
          provider:
            provider === "ga4"
              ? "google-analytics-data"
              : "google-search-console",
          displayName: "fixture",
          capabilities: [
            provider === "ga4"
              ? "measurement.collect.ga4"
              : "measurement.collect.search_console",
          ],
          secretRef: "FIXTURE_UNUSED_KEY",
          grantedScopes: [
            provider === "ga4"
              ? "https://www.googleapis.com/auth/analytics.readonly"
              : "https://www.googleapis.com/auth/webmasters.readonly",
          ],
          accountIdentity:
            provider === "ga4" ? "properties/12345" : "https://example.test/",
          manifestRevision: "fixture-1",
        }),
        "fixture",
      );
      await connections.setEnabled(applicationId, c.id, true);
      if (applicationId === other) otherGa4Id = c.id;
      else if (provider === "ga4") ga4Id = c.id;
      else gscId = c.id;
    }
    transport = new PgBossAgentTransport(
      new PgBoss({
        connectionString: url,
        schema: queueSchema,
        supervise: false,
      }),
      createLogger({ service: "queue-test", level: "silent" }),
    );
    stopTransport = () => transport.stop();
    await transport.start();
    coordinator = new AgentRunCoordinator(new PostgresRunStore(sql), transport);
  });
  afterAll(async () => {
    try {
      await stopTransport?.();
    } finally {
      await closeDatabase?.();
    }
  });
  it("recovers an acknowledged-but-lost enqueue and concurrent retries as one real run/message/pg-boss job", async () => {
    const requestId = randomUUID();
    const first = await Promise.all(
      Array.from({ length: 3 }, () =>
        service().queueGa4Collection(app, ga4(), "operator", requestId),
      ),
    );
    const initial = first[0]!;
    expect(new Set(first.map((r) => r.id)).size).toBe(1);
    const replay = await Promise.all([
      service().queueGa4Collection(app, ga4(), "operator", requestId),
      service().queueGa4Collection(app, ga4(), "operator", requestId),
    ]);
    expect(replay.map((r) => r.id)).toEqual([initial.id, initial.id]);
    const [counts] =
      await sql`SELECT (SELECT count(*)::int FROM agent_runs WHERE id=${initial.id}) AS runs,
      (SELECT count(*)::int FROM agent_messages WHERE run_id=${initial.id}) AS messages,
      (SELECT count(*)::int FROM ${sql(queueSchema)}.job WHERE id=${initial.id}) AS jobs`;
    expect(counts).toEqual({ runs: 1, messages: 1, jobs: 1 });
    await expect(
      service().queueGa4Collection(
        app,
        { ...ga4(), metrics: ["activeUsers"] },
        "operator",
        requestId,
      ),
    ).rejects.toThrow(/different request/);
    const next = await service().queueGa4Collection(
      app,
      ga4(),
      "operator",
      randomUUID(),
    );
    expect(next.id).not.toBe(initial.id);
  });
  it.each(["Search Console", "Google Play", "Apple"])(
    "repairs a post-enqueue audit failure without duplicating a %s run",
    async (provider) => {
      const requestId = randomUUID();
      const queue = () =>
        provider === "Apple"
          ? service().queueAppleStoreListingCollection(
              app,
              apple(),
              "operator",
              requestId,
            )
          : provider === "Google Play"
            ? service().queueGooglePlayListingCollection(
                app,
                play(),
                "operator",
                requestId,
              )
            : service().queueSearchConsoleCollection(
                app,
                gsc(),
                "operator",
                requestId,
              );
      const capability =
        provider === "Apple"
          ? "store_listing.collect.apple"
          : provider === "Google Play"
            ? "store_listing.collect.google_play"
            : "measurement.collect.search_console";
      audit.mockRejectedValueOnce(new Error("audit unavailable"));
      await expect(queue()).rejects.toThrow("audit unavailable");
      const recovered = await queue();
      const rows = await sql<
        { id: string }[]
      >`SELECT id FROM agent_runs WHERE application_id=${app} AND capability=${capability}`;
      expect(rows.map((r) => r.id)).toEqual([recovered.id]);
      expect(audit).toHaveBeenLastCalledWith(
        expect.objectContaining({ runId: recovered.id }),
      );
    },
  );
  it("replays concurrent Play listing requests as one job and rechecks exact intent and authorization", async () => {
    const requestId = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        service().queueGooglePlayListingCollection(
          app,
          play(),
          "operator",
          requestId,
        ),
      ),
    );
    const initial = results[0]!;
    expect(new Set(results.map((item) => item.id)).size).toBe(1);
    expect(initial.input).toEqual(play());
    expect(initial.input).not.toHaveProperty("requestId");
    await expect(
      service().queueGooglePlayListingCollection(
        app,
        { ...play(), includeScreenshots: false },
        "operator",
        requestId,
      ),
    ).rejects.toThrow(/different request/);
    await connections.setEnabled(app, playId, false);
    await expect(
      service().queueGooglePlayListingCollection(
        app,
        play(),
        "operator",
        requestId,
      ),
    ).rejects.toThrow(/cannot collect/);
    await connections.setEnabled(app, playId, true);
    audit.mockRejectedValueOnce(new Error("audit unavailable"));
    await expect(
      service().queueGooglePlayListingCollection(
        app,
        play(),
        "operator",
        requestId,
      ),
    ).rejects.toThrow("audit unavailable");
    const replay = await service().queueGooglePlayListingCollection(
      app,
      play(),
      "operator",
      requestId,
    );
    expect(replay.id).toBe(initial.id);
    const [counts] = await sql`SELECT
      (SELECT count(*)::int FROM agent_runs WHERE id=${initial.id}) AS runs,
      (SELECT count(*)::int FROM agent_messages WHERE run_id=${initial.id}) AS messages,
      (SELECT count(*)::int FROM ${sql(queueSchema)}.job WHERE id=${initial.id}) AS jobs`;
    expect(counts).toEqual({ runs: 1, messages: 1, jobs: 1 });
    const differentActor = await service().queueGooglePlayListingCollection(
      app,
      play(),
      "other-operator",
      requestId,
    );
    expect(differentActor.id).not.toBe(initial.id);
    await expect(
      service().queueGooglePlayListingCollection(
        other,
        play(),
        "operator",
        requestId,
      ),
    ).rejects.toThrow();
    await expect(
      service().queueGooglePlayListingCollection(
        app,
        play(),
        "operator",
        "invalid",
      ),
    ).rejects.toThrow();
  });
  it("retains one Apple run/message/job across concurrency, lost acknowledgment and current authority changes", async () => {
    const requestId = randomUUID();
    const queue = () =>
      service().queueAppleStoreListingCollection(
        app,
        apple(),
        "operator",
        requestId,
      );
    const results = await Promise.all([queue(), queue(), queue()]);
    const initial = results[0]!;
    expect(new Set(results.map((run) => run.id)).size).toBe(1);
    expect(initial.input).toEqual(apple());
    expect(initial.input).not.toHaveProperty("requestId");
    await expect(
      service().queueAppleStoreListingCollection(
        app,
        { ...apple(), platform: "MAC_OS" },
        "operator",
        requestId,
      ),
    ).rejects.toThrow(/different request/);
    await connections.setEnabled(app, appleId, false);
    await expect(queue()).rejects.toThrow(/cannot collect/);
    await connections.setEnabled(app, appleId, true);
    audit.mockRejectedValueOnce(new Error("audit unavailable"));
    await expect(queue()).rejects.toThrow("audit unavailable");
    expect((await queue()).id).toBe(initial.id);
    const [configurationRow] = await sql<
      Array<{ configuration: unknown }>
    >`SELECT configuration FROM application_configurations WHERE application_id=${app}`;
    const originalConfiguration = ApplicationConfigurationSchema.parse(
      configurationRow?.configuration,
    );
    await sql`UPDATE application_configurations SET configuration=${sql.json({ ...originalConfiguration, stores: { ...originalConfiguration.stores, appleAppId: "999999999" } })} WHERE application_id=${app}`;
    try {
      await expect(queue()).rejects.toThrow(/cannot collect/);
    } finally {
      await sql`UPDATE application_configurations SET configuration=${sql.json(originalConfiguration)} WHERE application_id=${app}`;
    }
    expect((await queue()).id).toBe(initial.id);
    const [counts] = await sql`SELECT
      (SELECT count(*)::int FROM agent_runs WHERE id=${initial.id}) AS runs,
      (SELECT count(*)::int FROM agent_messages WHERE run_id=${initial.id}) AS messages,
      (SELECT count(*)::int FROM ${sql(queueSchema)}.job WHERE id=${initial.id}) AS jobs`;
    expect(counts).toEqual({ runs: 1, messages: 1, jobs: 1 });
    expect(
      (
        await service().queueAppleStoreListingCollection(
          app,
          apple(),
          "other-operator",
          requestId,
        )
      ).id,
    ).not.toBe(initial.id);
    await expect(
      service().queueAppleStoreListingCollection(
        other,
        apple(),
        "operator",
        requestId,
      ),
    ).rejects.toThrow();
    await expect(
      service().queueAppleStoreListingCollection(
        app,
        apple(),
        "operator",
        "bad",
      ),
    ).rejects.toThrow();
  });
  it("scopes keys to operator/application and refuses foreign connections, UUIDs and changed intent", async () => {
    const id = randomUUID();
    const a = await service().queueGa4Collection(app, ga4(), "operator-a", id);
    const b = await service().queueGa4Collection(app, ga4(), "operator-b", id);
    const c = await service().queueGa4Collection(
      other,
      ga4(otherGa4Id),
      "operator-a",
      id,
    );
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
    await expect(
      service().queueGa4Collection(other, ga4(), "operator-a", id),
    ).rejects.toThrow(/not found/);
    await expect(
      service().queueGa4Collection(app, ga4(), "operator-a", "invalid"),
    ).rejects.toThrow();
    await connections.setEnabled(app, ga4Id, false);
    await expect(
      service().queueGa4Collection(app, ga4(), "operator-a", id),
    ).rejects.toThrow(/cannot collect/);
    await connections.setEnabled(app, ga4Id, true);
  });
}
