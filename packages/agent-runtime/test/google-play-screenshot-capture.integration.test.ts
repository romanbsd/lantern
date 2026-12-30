import { IdempotencyKeySchema } from "@lantern/contracts";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import postgres from "postgres";
import {
  parseCompanyDefinition,
  type Run,
  type IntegrationConnection,
} from "@lantern/company-model";
import {
  GooglePlayMcpListingCollector,
  downloadGooglePlayScreenshot,
  StoreScreenshotError,
} from "@lantern/adapters";
import {
  PostgresIntegrationConnectionStore,
  PostgresMeasurementStore,
  PostgresStoreListingStore,
} from "@lantern/db";
import type { ArtifactBlobStore } from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { createGooglePlayListingCollectionHandler } from "../src/google-play-listing-collection.js";
import { captureGooglePlayScreenshots } from "../src/store-screenshot-capture.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("Google Play screenshot collection PostgreSQL integration", () => {
    it("requires the disposable integration database", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_screenshots_${randomUUID().replaceAll("-", "")}`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = randomUUID();
  const otherApplicationId = randomUUID();
  const connectionId = randomUUID();
  const now = "2026-10-18T00:00:00.000Z";
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlLsAAAAASUVORK5CYII=",
    "base64",
  );
  const sha256 = createHash("sha256").update(png).digest("hex");
  let sql: ReturnType<typeof postgres>;
  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA "${schema}"`);
    await sql.unsafe(`SET search_path TO "${schema}",public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const dir = new URL("../../db/migrations/", import.meta.url);
      await sql.unsafe(
        readdirSync(dir)
          .filter((name) => /^\d+.*\.sql$/.test(name))
          .sort()
          .map((name) => readFileSync(new URL(name, dir), "utf8"))
          .join("\n"),
      );
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros)
      VALUES (${applicationId},${companyId},${applicationId},'Screenshots','active',1000000),
      (${otherApplicationId},${companyId},${otherApplicationId},'Other','active',1000000)`;
    await sql`INSERT INTO integration_connections(id,company_id,application_id,scope,provider,display_name,
      capabilities,secret_ref,granted_scopes,account_identity,manifest_revision,created_by,enabled,health_status)
      VALUES (${connectionId},${companyId},${applicationId},'application','google-play-mcp','Play',
      '["store_listing.collect.google_play"]','PLAY_KEY','["https://www.googleapis.com/auth/androidpublisher"]',
      'applications/com.example.spore','fixture-v1','operator',true,'healthy')`;
  });
  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await sql.end();
  });

  function run(): Run {
    const id = randomUUID();
    return parseCompanyDefinition<Run>("Run", {
      id,
      type: "run",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: "operator" },
      traceId: id,
      causationId: null,
      correlationId: null,
      provenance: [],
      role: "aso-release-manager",
      capability: "store_listing.collect.google_play",
      status: "running",
      input: {
        connectionId,
        expectedAccountIdentity: "applications/com.example.spore",
        includeScreenshots: true,
      },
      parentRunId: null,
      roleRevision: null,
      startedAt: now,
      completedAt: null,
    });
  }

  function harness(failImage = false) {
    const objects = new Map<string, Uint8Array>();
    const put = vi.fn<ArtifactBlobStore["put"]>(async (input) => {
      objects.set(input.key, Uint8Array.from(input.bytes));
    });
    const blobs: ArtifactBlobStore = {
      backend: "s3",
      put,
      get: async (input) => {
        const bytes = objects.get(input.key);
        if (!bytes) throw new Error("Missing object");
        return bytes;
      },
    };
    const artifacts = new PostgresMeasurementStore(sql, { blobStore: blobs });
    const store = new PostgresStoreListingStore(sql);
    const collector = new GooglePlayMcpListingCollector({
      listTools: async () =>
        [
          "edits_insert",
          "edits_details_get",
          "edits_listings_list",
          "edits_delete",
          "edits_images_list",
        ].map((name) => ({ name })),
      callTool: async (name, args) => {
        if (name === "edits_insert") return { id: "edit-1" };
        if (name === "edits_details_get") return { defaultLanguage: "en-US" };
        if (name === "edits_listings_list")
          return {
            listings: [
              {
                language: "en-US",
                title: "Spore",
                shortDescription: "Routine",
              },
            ],
          };
        if (name === "edits_images_list")
          return {
            images:
              args.imageType === "phoneScreenshots"
                ? [
                    {
                      id: failImage ? "failure-one" : "one",
                      url: "https://lh3.googleusercontent.com/one",
                      sha256,
                    },
                    {
                      id: failImage ? "failure-two" : "two",
                      url: "https://lh3.googleusercontent.com/two",
                      sha256,
                    },
                  ]
                : [],
          };
        return {};
      },
    });
    const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
      if (failImage && String(url).endsWith("two"))
        return new Response("bad", {
          headers: { "content-type": "image/png" },
        });
      return new Response(png, { headers: { "content-type": "image/png" } });
    });
    const capture: NonNullable<
      Parameters<
        typeof createGooglePlayListingCollectionHandler
      >[0]["captureScreenshots"]
    > = (run, collected, collectedAt) =>
      captureGooglePlayScreenshots({
        run,
        collected,
        collectedAt,
        artifacts,
        download: (source, maxBytes) =>
          downloadGooglePlayScreenshot(source, {
            maxBytes,
            timeoutMs: 1000,
            fetch,
          }),
      });
    const collect = vi.fn(
      async (_connection: IntegrationConnection, include?: boolean) =>
        collector.collect("com.example.spore", include),
    );
    const handler = (withCapture = true, observedAt = now) =>
      createGooglePlayListingCollectionHandler({
        connections: new PostgresIntegrationConnectionStore(sql),
        store,
        collect,
        expectedManifestRevision: "fixture-v1",
        now: () => new Date(observedAt),
        loadConfiguration: async () => ({
          productSummary: "Screenshot fixture",
          stores: { googlePlayPackage: "com.example.spore" },
        }),
        ...(withCapture ? { captureScreenshots: capture } : {}),
      });
    return {
      handler,
      store,
      artifacts,
      put,
      objects,
      collect,
      fetch,
      collector,
      capture,
    };
  }

  it("refuses before any upstream read when object storage is missing", async () => {
    const h = harness();
    await expect(
      h.handler(false)({
        run: run(),
        progress: async () => {},
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/object storage/);
    expect(h.collect).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("runs the real adapter→worker→object metadata→snapshot path and reuses verified artifacts", async () => {
    const h = harness();
    const r = run();
    const result = await h.handler()({
      run: r,
      progress: async () => {},
      isCancellationRequested: async () => false,
    });
    expect(result).toMatchObject({
      screenshotsDeferred: false,
      screenshotCount: 2,
    });
    const snapshots = await h.store.listSnapshots(applicationId);
    expect(snapshots[0]?.content.screenshots).toMatchObject([
      { position: 0, width: 1, height: 1, contentSha256: sha256 },
      { position: 1, width: 1, height: 1, contentSha256: sha256 },
    ]);
    const rows =
      await sql`SELECT id::text, content, storage_backend, content_sha256 FROM raw_artifacts WHERE application_id = ${applicationId} AND causation_id = ${r.id} AND stream = 'listing-screenshots'`;
    expect(rows).toHaveLength(2);
    expect(
      rows.every(
        (row) =>
          row.content === null &&
          row.storage_backend === "s3" &&
          row.content_sha256 === sha256,
      ),
    ).toBe(true);
    const id = rows[0]?.id as string;
    await expect(
      h.artifacts.getArtifact(applicationId, id),
    ).resolves.toMatchObject({
      content: png.toString("base64"),
      sensitivity: "internal",
    });
    await expect(
      h.artifacts.getArtifact(otherApplicationId, id),
    ).resolves.toBeNull();
    const first = snapshots[0]!;
    const proposal = await h.store.createProposal(
      applicationId,
      {
        requestId: IdempotencyKeySchema.parse(randomUUID()),
        platform: first.platform,
        externalAppId: first.externalAppId,
        expectedBaseRevisionSha256: first.revisionSha256,
        evidenceIds: [...first.evidenceIds],
        opportunityIds: [],
        targetContent: {
          ...first.content,
          localizations: first.content.localizations.map((locale) => ({
            ...locale,
            shortDescription: "Future proposal",
          })),
        },
      },
      "operator",
    );
    const nextRun = run();
    const repeated = await h.handler(
      true,
      "2026-10-18T01:00:00.000Z",
    )({
      run: nextRun,
      progress: async () => {},
      isCancellationRequested: async () => false,
    });
    expect(repeated).toMatchObject({ version: 2, screenshotCount: 2 });
    const fresh = await h.store.listSnapshots(applicationId);
    expect(fresh).toHaveLength(2);
    expect(fresh[0]).toMatchObject({
      version: 2,
      revisionSha256: first.revisionSha256,
      collectedAt: "2026-10-18T01:00:00.000Z",
      content: first.content,
    });
    expect(fresh[0]?.evidenceIds).not.toEqual(first.evidenceIds);
    expect(fresh.find((snapshot) => snapshot.id === first.id)).toEqual(first);
    await expect(
      h.store.requireCurrentProposal(applicationId, proposal.id),
    ).resolves.toEqual(proposal);
    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(
      h.put.mock.calls.filter(
        ([artifact]) => artifact.mediaType === "image/png",
      ),
    ).toHaveLength(2);
    const receipts =
      await sql`SELECT artifact_id::text FROM evidence_records WHERE application_id = ${applicationId} AND causation_id = ${r.id}`;
    const receipt = await h.artifacts.getArtifact(
      applicationId,
      receipts[0]?.artifact_id as string,
    );
    expect(receipt).toMatchObject({
      stream: "listing-screenshot-receipts",
      mediaType: "application/json",
    });
    expect(JSON.parse(receipt!.content)).toMatchObject({
      accountIdentity: "applications/com.example.spore",
      providerResult: {
        screenshots: expect.arrayContaining([
          expect.objectContaining({
            locale: "en-US",
            imageType: "phoneScreenshots",
            response: {
              images: expect.arrayContaining([
                expect.objectContaining({ id: "one", sha256 }),
              ]),
            },
          }),
        ]),
      },
    });
    expect(createHash("sha256").update(receipt!.content).digest("hex")).toBe(
      receipt!.contentSha256,
    );
  });

  it("cannot advance a listing snapshot after a partial asset failure", async () => {
    const h = harness(true);
    const r = run();
    const before = await h.store.listSnapshots(applicationId);
    await expect(
      h.handler()({
        run: r,
        progress: async () => {},
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/provider digest/);
    expect(await h.store.listSnapshots(applicationId)).toEqual(before);
    const artifacts =
      await sql`SELECT id FROM raw_artifacts WHERE application_id = ${applicationId} AND causation_id = ${r.id} AND stream = 'listing-screenshots'`;
    expect(artifacts).toHaveLength(1);
    const evidence =
      await sql`SELECT id FROM evidence_records WHERE application_id = ${applicationId} AND causation_id = ${r.id}`;
    expect(evidence).toHaveLength(0);
  });

  it("fails closed on incomplete enumeration before making any download", async () => {
    const h = harness();
    const r = run();
    await expect(
      h.capture(
        r,
        {
          content: (await h.collector.collect("com.example.spore")).content,
          providerResultSha256Input: {},
        },
        now,
      ),
    ).rejects.toBeInstanceOf(StoreScreenshotError);
    expect(h.fetch).not.toHaveBeenCalled();
  });
}
