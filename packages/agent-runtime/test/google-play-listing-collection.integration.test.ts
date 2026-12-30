import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  ApplicationConfigurationSchema,
  customerVoiceCollectionCapability,
  googlePlayConsoleProvider,
  googlePlayListingCollectionCapability,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
} from "@lantern/contracts";
import {
  PostgresIntegrationConnectionStore,
  PostgresRunStore,
  PostgresStoreListingStore,
} from "@lantern/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGooglePlayListingCollectionHandler } from "../src/google-play-listing-collection.js";

const databaseUrl = databaseUrlForTests();
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

if (!databaseUrl) {
  describe.skip("Google Play listing collection PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_listing_collection_${randomBytes(6).toString("hex")}`;
  const applicationId = randomUUID();
  const connectionId = randomUUID();
  const manifestRevision = "fixture-google-play-mcp-v1";
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA "${schema}"`);
    await sql.unsafe(`SET search_path TO "${schema}", public`);
    await sql`SELECT pg_advisory_lock(724651989)`;
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      for (const name of readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort())
        await sql.unsafe(readFileSync(new URL(name, directory), "utf8"));
    } finally {
      await sql`SELECT pg_advisory_unlock(724651989)`;
    }
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, ${`listing-${applicationId}`}, 'Listing fixture', 'active', 1000000)`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES (${applicationId}, ${sql.json(
        ApplicationConfigurationSchema.parse({
          productSummary: "Google Play listing fixture",
          stores: { googlePlayPackage: "com.example.listingfixture" },
        }),
      )})`;
    await sql`INSERT INTO integration_connections (
      id, company_id, application_id, scope, provider, display_name,
      capabilities, granted_scopes, account_identity, manifest_revision,
      secret_ref, health_status, enabled, created_by
    ) VALUES (
      ${connectionId}, ${companyId}, ${applicationId}, 'application',
      ${googlePlayMcpProvider}, 'Listing fixture',
      ${sql.json([googlePlayListingCollectionCapability])},
      ${sql.json([googlePlayPublisherScope])}, 'applications/com.example.listingfixture',
      ${manifestRevision}, 'FIXTURE_ONLY_SECRET', 'healthy', true, 'test'
    )`;
  }, 30_000);

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("records a trusted listing while exposing an unavailable review observation when no review source is bound", async () => {
    const runId = randomUUID();
    const traceId = randomUUID();
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id
    ) VALUES (
      ${runId}, ${companyId}, ${applicationId}, 'aso-release-manager',
      ${googlePlayListingCollectionCapability}, 'running',
      ${sql.json({ connectionId, expectedAccountIdentity: "applications/com.example.listingfixture" })},
      ${runId}, ${traceId}, 'human', 'test'
    )`;
    const run = await new PostgresRunStore(sql).get(applicationId, runId);
    if (!run) throw new Error("Missing Google Play listing run fixture");
    const handler = createGooglePlayListingCollectionHandler({
      connections: new PostgresIntegrationConnectionStore(sql),
      store: new PostgresStoreListingStore(sql),
      expectedManifestRevision: manifestRevision,
      loadConfiguration: async (id) => {
        const [row] = await sql<{ configuration: unknown }[]>`
          SELECT configuration FROM application_configurations WHERE application_id = ${id}
        `;
        return row?.configuration;
      },
      now: () => new Date("2026-10-18T00:00:00.000Z"),
      collect: async () => ({
        content: {
          defaultLocale: "en-US",
          localizations: [
            {
              locale: "en-US",
              name: "Listing fixture",
              subtitle: "A calm companion",
              shortDescription: "A short description",
              fullDescription: "A full description",
              promotionalText: null,
              keywords: [],
              releaseNotes: null,
            },
          ],
          screenshots: [],
          rating: null,
          reviews: [],
        },
        providerResultSha256Input: {
          details: { defaultLanguage: "en-US" },
          listings: [{ language: "en-US", title: "Listing fixture" }],
        },
      }),
    });
    const output = (await handler({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    })) as { snapshotId: string; evidenceId: string };
    const snapshotId = output.snapshotId;
    const snapshot = await new PostgresStoreListingStore(sql).requireSnapshot(
      applicationId,
      snapshotId,
    );
    expect(snapshot.ownedReviewRatingObservation).toBeNull();
    expect(snapshot.evidenceIds).toHaveLength(1);
  });

  it("captures a truthful empty observation and rechecks the binding even without source rows", async () => {
    const reviewConnectionId = randomUUID();
    await sql`INSERT INTO integration_connections (
      id, company_id, application_id, scope, provider, display_name,
      capabilities, granted_scopes, account_identity, manifest_revision,
      secret_ref, health_status, enabled, created_by
    ) VALUES (
      ${reviewConnectionId}, ${companyId}, ${applicationId}, 'application',
      ${googlePlayConsoleProvider}, 'Review fixture',
      ${sql.json([customerVoiceCollectionCapability])}, ${sql.json([googlePlayPublisherScope])},
      'applications/com.example.listingfixture', 'fixture-review-v1',
      'FIXTURE_ONLY_SECRET', 'healthy', true, 'test'
    )`;
    const runId = randomUUID();
    const traceId = randomUUID();
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id
    ) VALUES (
      ${runId}, ${companyId}, ${applicationId}, 'aso-release-manager',
      ${googlePlayListingCollectionCapability}, 'running',
      ${sql.json({ connectionId, expectedAccountIdentity: "applications/com.example.listingfixture" })},
      ${runId}, ${traceId}, 'human', 'test'
    )`;
    const run = await new PostgresRunStore(sql).get(applicationId, runId);
    if (!run) throw new Error("Missing Google Play listing run fixture");
    const handler = createGooglePlayListingCollectionHandler({
      connections: new PostgresIntegrationConnectionStore(sql),
      store: new PostgresStoreListingStore(sql),
      expectedManifestRevision: manifestRevision,
      loadConfiguration: async (id) => {
        const [row] = await sql<{ configuration: unknown }[]>`
          SELECT configuration FROM application_configurations WHERE application_id = ${id}
        `;
        return row?.configuration;
      },
      now: () => new Date("2026-10-18T00:00:00.000Z"),
      collect: async () => ({
        content: {
          defaultLocale: "en-US",
          localizations: [
            {
              locale: "en-US",
              name: "Listing fixture",
              subtitle: "An empty-source listing",
              shortDescription: "A short description",
              fullDescription: "A full description",
              promotionalText: null,
              keywords: [],
              releaseNotes: null,
            },
          ],
          screenshots: [],
          rating: null,
          reviews: [],
        },
        providerResultSha256Input: {
          details: {
            defaultLanguage: "en-US",
            subtitle: "An empty-source listing",
          },
          listings: [
            {
              language: "en-US",
              title: "Listing fixture",
              subtitle: "An empty-source listing",
            },
          ],
        },
      }),
    });
    const output = (await handler({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    })) as { snapshotId: string; evidenceId: string };
    const snapshotId = output.snapshotId;
    const store = new PostgresStoreListingStore(sql);
    const snapshot = await store.requireSnapshot(applicationId, snapshotId);
    expect(snapshot.ownedReviewRatingObservation).toMatchObject({
      status: "available",
      content: {
        coverageState: "no_data",
        reviewCount: 0,
        ratedReviewCount: 0,
        unratedReviewCount: 0,
        invalidReviewCount: 0,
      },
    });
    expect(snapshot.evidenceIds).toContain(
      snapshot.ownedReviewRatingObservation?.evidenceId,
    );
    const [storedObservation] = await sql<
      Array<{ source_state: string; ref_count: number }>
    >`
      SELECT observation.full_content->'source'->>'state' AS source_state,
        jsonb_array_length(observation.full_content->'sourceEvidenceRefs') AS ref_count
      FROM store_listing_owned_review_observations observation
      WHERE observation.application_id = ${applicationId}
        AND observation.snapshot_id = ${snapshotId}
    `;
    expect(storedObservation).toEqual({ source_state: "never", ref_count: 0 });

    await sql`UPDATE integration_connections SET health_status = 'unavailable'
      WHERE application_id = ${applicationId} AND id = ${reviewConnectionId}`;
    await expect(
      store.requireSnapshot(applicationId, snapshotId),
    ).resolves.toMatchObject({
      ownedReviewRatingObservation: {
        status: "unavailable",
        evidenceId: snapshot.ownedReviewRatingObservation?.evidenceId,
      },
    });
  });
}
