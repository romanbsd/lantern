import { randomUUID, createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import postgres from "postgres";
import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import { parseCompanyDefinition, type Run } from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  type ArtifactBlobStore,
} from "@lantern/contracts";
import {
  AppleStoreListingCollector,
  downloadAppleStoreScreenshot,
} from "@lantern/adapters";
import {
  PostgresIntegrationConnectionStore,
  PostgresMeasurementStore,
  PostgresStoreListingStore,
  PostgresDashboardStore,
  MAX_RAW_ARTIFACT_BYTES,
  MeasurementLimitError,
  rawArtifactBytes,
} from "@lantern/db";
import { isNonRetryableAgentError } from "../src/execution-error.js";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  createAppleStoreListingCollectionHandler,
  type AppleListingCollector,
} from "../src/apple-store-listing-collection.js";
import { captureAppleStoreScreenshots } from "../src/apple-store-screenshot-capture.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("Apple screenshot capture PostgreSQL", () => {
    it("requires the disposable integration database", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_apple_images_${randomUUID().replaceAll("-", "")}`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId = randomUUID(),
    otherApplicationId = randomUUID(),
    connectionId = randomUUID();
  const now = "2026-10-18T00:00:00.000Z";
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlLsAAAAASUVORK5CYII=",
    "base64",
  );
  const sha256 = createHash("sha256").update(png).digest("hex");
  const objects = new Map<string, Uint8Array>();
  let sql: ReturnType<typeof postgres>;
  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA "${schema}"`);
    await sql.unsafe(`SET search_path TO "${schema}", public`);
    await sql`SELECT pg_advisory_lock(724651987)`;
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
      await sql`SELECT pg_advisory_unlock(724651987)`;
    }
    await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros)
      VALUES (${applicationId},${companyId},${applicationId},'Apple images','active',1000000), (${otherApplicationId},${companyId},${otherApplicationId},'Other','active',1000000)`;
    await sql`INSERT INTO application_configurations(application_id,configuration) VALUES (${applicationId}, ${sql.json(ApplicationConfigurationSchema.parse({ productSummary: "Apple screenshot fixture", stores: { appleAppId: "123" } }))})`;
    await sql`INSERT INTO integration_connections(id,company_id,application_id,scope,provider,display_name,capabilities,secret_ref,granted_scopes,account_identity,manifest_revision,created_by,enabled,health_status)
      VALUES (${connectionId},${companyId},${applicationId},'application','apple-app-store-connect','Apple','["store_listing.collect.apple"]','FIXTURE_ASC_KEY','["appstoreconnect.app_metadata.read"]','apps/123','apple-store-listings-v1','fixture',true,'healthy')`;
  }, 30_000);
  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await sql.end({ timeout: 5 });
  });

  const resource = (
    id: string,
    type: string,
    attributes: Record<string, unknown>,
    relationships?: Record<string, unknown>,
  ) => ({ id, type, attributes, ...(relationships ? { relationships } : {}) });
  const link = (type: string, id: string) => ({ data: { type, id } });
  function run(includeScreenshots = true): Run {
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
      capability: "store_listing.collect.apple",
      status: "running",
      input: {
        connectionId,
        expectedAccountIdentity: "apps/123",
        platform: "IOS",
        ...(includeScreenshots ? { includeScreenshots: true } : {}),
      },
      parentRunId: null,
      roleRevision: null,
      startedAt: now,
      completedAt: null,
    });
  }
  function harness(
    options: {
      badImage?: boolean;
      failBlob?: boolean;
      assetId?: string;
      imageBytes?: Uint8Array;
      maxObjectBytes?: number;
    } = {},
  ) {
    const assetId = options.assetId ?? "shared-image";
    const apiFetch = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      let data: unknown, included: unknown[] | undefined;
      if (url.pathname === "/v1/apps/123")
        data = resource("123", "apps", { primaryLocale: "en-US" });
      else if (url.pathname === "/v1/apps/123/appInfos")
        data = [
          resource("info", "appInfos", {
            appStoreState: "PREPARE_FOR_SUBMISSION",
          }),
        ];
      else if (url.pathname === "/v1/appInfos/info/appInfoLocalizations")
        data = [
          resource("name", "appInfoLocalizations", {
            locale: "en-US",
            name: "Fixture",
          }),
        ];
      else if (url.pathname === "/v1/apps/123/appStoreVersions")
        data = [
          resource("version", "appStoreVersions", {
            platform: "IOS",
            versionString: "1.0",
            appStoreState: "PREPARE_FOR_SUBMISSION",
          }),
        ];
      else if (
        url.pathname ===
        "/v1/appStoreVersions/version/appStoreVersionLocalizations"
      )
        data = [
          resource(
            "locale",
            "appStoreVersionLocalizations",
            { locale: "en-US", description: "A fixture" },
            { appStoreVersion: link("appStoreVersions", "version") },
          ),
        ];
      else if (
        url.pathname === "/v1/appStoreVersionLocalizations/locale/placements"
      ) {
        data = ["FUTURE_PROFILE", "ANOTHER_PROFILE"].map((group, index) =>
          resource(
            `placement-${String(index)}`,
            "appAssetLibraryPlacements",
            {
              mediaType: "IMAGE",
              placementType: "APP_SCREENSHOT",
              placementGroup: group,
              state: "PARENT_PREPARE_FOR_SUBMISSION",
            },
            {
              image: link("appAssetLibraryImages", assetId),
              appStoreVersionLocalization: link(
                "appStoreVersionLocalizations",
                "locale",
              ),
            },
          ),
        );
        included = [
          resource(assetId, "appAssetLibraryImages", {
            category: "APP_SCREENSHOTS_AND_PREVIEWS",
            state: "PREPARE_FOR_SUBMISSION",
            imageAsset: {
              templateUrl: `https://is1.mzstatic.com/image/${assetId}/{w}x{h}bb.{f}`,
              width: 1,
              height: 1,
            },
          }),
        ];
      } else throw new Error(`Unexpected fixture API path ${url.pathname}`);
      return Response.json({
        data,
        ...(included ? { included } : {}),
        links: { next: null },
      });
    });
    const imageFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(
          new Uint8Array(
            options.badImage
              ? Buffer.from("not an image")
              : (options.imageBytes ?? png),
          ),
          {
            headers: { "content-type": "image/png" },
          },
        ),
    );
    let puts = 0;
    const put = vi.fn<ArtifactBlobStore["put"]>(async (input) => {
      if (options.failBlob && ++puts === 2)
        throw new Error("Fixture image persistence failed");
      objects.set(input.key, Uint8Array.from(input.bytes));
    });
    const blobStore: ArtifactBlobStore = {
      backend: "s3",
      put,
      get: async (input) => {
        const bytes = objects.get(input.key);
        if (!bytes) throw new Error("Missing fixture object");
        return bytes;
      },
    };
    const artifacts = new PostgresMeasurementStore(sql, {
      blobStore,
      ...(options.maxObjectBytes === undefined
        ? {}
        : { maxObjectBytes: options.maxObjectBytes }),
    });
    const store = new PostgresStoreListingStore(sql);
    const collector = new AppleStoreListingCollector(
      { getToken: async () => "fixture-only-token" },
      1000,
      apiFetch,
    );
    const collect = vi.fn<AppleListingCollector>(
      async (_connection, platform, includeScreenshots?: true) =>
        collector.collect("123", platform, {
          includeScreenshots: includeScreenshots === true,
        }),
    );
    const captureScreenshots = (
      r: Run,
      collected: Awaited<ReturnType<typeof collect>>,
      collectedAt: string,
    ) =>
      captureAppleStoreScreenshots({
        run: r,
        collected,
        collectedAt,
        artifacts,
        download: (source, maxBytes) =>
          downloadAppleStoreScreenshot(source, {
            timeoutMs: 1000,
            maxBytes,
            fetch: imageFetch,
          }),
      });
    const handler = (withCapture = true) =>
      createAppleStoreListingCollectionHandler({
        connections: new PostgresIntegrationConnectionStore(sql),
        store,
        collect,
        ...(withCapture ? { captureScreenshots } : {}),
        now: () => new Date(now),
        loadConfiguration: async (id) => {
          const [row] = await sql<
            { configuration: unknown }[]
          >`SELECT configuration FROM application_configurations WHERE application_id=${id}`;
          return row?.configuration;
        },
      });
    const execute = (r: Run, withCapture = true) =>
      handler(withCapture)({
        run: r,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      });
    return { execute, store, artifacts, apiFetch, imageFetch, put };
  }

  it("runs the real native adapter→worker→blob metadata→snapshot→listing path and reuses an observed immutable image", async () => {
    const h = harness(),
      firstRun = run();
    expect(await h.execute(firstRun)).toMatchObject({
      screenshotsDeferred: false,
      screenshotCount: 2,
    });
    const [first] = await h.store.listSnapshots(applicationId);
    expect(first?.content.screenshots).toEqual([
      {
        artifactId: expect.any(String),
        locale: "en-US",
        deviceClass: "FUTURE_PROFILE",
        position: 0,
        contentSha256: sha256,
        width: 1,
        height: 1,
      },
      {
        artifactId: expect.any(String),
        locale: "en-US",
        deviceClass: "ANOTHER_PROFILE",
        position: 0,
        contentSha256: sha256,
        width: 1,
        height: 1,
      },
    ]);
    const artifactId = first!.content.screenshots[0]!.artifactId;
    expect(first!.content.screenshots[1]!.artifactId).toBe(artifactId);
    const [row] = await sql<
      {
        content: string | null;
        storage_backend: string;
        byte_size: number;
        content_sha256: string;
      }[]
    >`SELECT content,storage_backend,byte_size,content_sha256 FROM raw_artifacts WHERE application_id=${applicationId} AND id=${artifactId}`;
    expect(row).toMatchObject({
      content: null,
      storage_backend: "s3",
      byte_size: png.length,
      content_sha256: sha256,
    });
    expect(
      Buffer.from(
        rawArtifactBytes(
          (await h.artifacts.getArtifact(applicationId, artifactId))!,
        ),
      ),
    ).toEqual(png);
    expect(
      await h.artifacts.getArtifact(otherApplicationId, artifactId),
    ).toBeNull();
    const [evidence] = await sql<
      { artifact_id: string; content: Record<string, unknown> }[]
    >`SELECT artifact_id,content FROM evidence_records WHERE application_id=${applicationId} AND causation_id=${firstRun.id}`;
    expect(evidence?.content).toMatchObject({
      screenshotsDeferred: false,
      screenshotCount: 2,
      screenshotVerification: "observed_rendered_cdn_bytes",
    });
    const receipt = await h.artifacts.getArtifact(
      applicationId,
      evidence!.artifact_id,
    );
    const receiptBody = Buffer.from(rawArtifactBytes(receipt!)).toString(
      "utf8",
    );
    expect(JSON.parse(receiptBody)).toMatchObject({
      accountIdentity: "apps/123",
      verification: "observed_rendered_cdn_bytes",
    });
    expect(receiptBody).not.toContain("fixture-only-token");
    await h.execute(run());
    const [fresh] = await h.store.listSnapshots(applicationId);
    expect(fresh?.version).toBe(first!.version + 1);
    expect(fresh?.revisionSha256).toBe(first!.revisionSha256);
    expect(h.imageFetch).toHaveBeenCalledTimes(2);
    expect(
      h.apiFetch.mock.calls.every(
        ([, init]) => init?.method === "GET" && init.redirect === "manual",
      ),
    ).toBe(true);
    const listing = await new PostgresDashboardStore(sql).applicationListing(
      applicationId,
    );
    expect(listing?.snapshots[0]?.content.screenshots).toEqual(
      first?.content.screenshots,
    );
  });
  it("preserves metadata-only defaults without any placement or blob calls", async () => {
    const h = harness(),
      r = run(false);
    expect(await h.execute(r)).toMatchObject({ screenshotsDeferred: true });
    expect(h.apiFetch).toHaveBeenCalledTimes(5);
    expect(h.imageFetch).not.toHaveBeenCalled();
    expect(h.put).not.toHaveBeenCalled();
    const [snapshot] = await h.store.listSnapshots(applicationId);
    expect(snapshot?.content.screenshots).toEqual([]);
  });
  it.each(["bytes", "blob"])(
    "does not create a complete snapshot after %s failure",
    async (kind) => {
      const h = harness({
          badImage: kind === "bytes",
          failBlob: kind === "blob",
          assetId: randomUUID(),
        }),
        r = run();
      await expect(h.execute(r)).rejects.toThrow();
      const snapshots =
        await sql`SELECT id FROM store_listing_snapshots WHERE application_id=${applicationId} AND request_id=${`apple-store-listing:${r.id}`}`;
      const evidence =
        await sql`SELECT id FROM evidence_records WHERE application_id=${applicationId} AND causation_id=${r.id}`;
      expect(snapshots).toEqual([]);
      expect(evidence).toEqual([]);
      const receipts =
        await sql`SELECT id FROM raw_artifacts WHERE application_id=${applicationId} AND causation_id=${r.id} AND stream='listing-screenshot-receipts'`;
      expect(receipts).toHaveLength(1);
    },
  );
  it("classifies configured screenshot object size limits as permanent and records no snapshot", async () => {
    const oversizedPng = Buffer.concat([
      png,
      Buffer.alloc(MAX_RAW_ARTIFACT_BYTES - png.length + 1),
    ]);
    const h = harness({
        assetId: randomUUID(),
        imageBytes: oversizedPng,
        maxObjectBytes: MAX_RAW_ARTIFACT_BYTES,
      }),
      r = run();
    let failure: unknown;
    try {
      await h.execute(r);
    } catch (error) {
      failure = error;
    }
    expect(isNonRetryableAgentError(failure)).toBe(true);
    expect(failure).toMatchObject({
      name: "NonRetryableAgentError",
      cause: expect.any(MeasurementLimitError),
    });
    expect(h.apiFetch).toHaveBeenCalled();
    expect(h.imageFetch).toHaveBeenCalledOnce();
    expect(h.put).toHaveBeenCalledOnce();
    expect(h.put.mock.calls[0]?.[0]).toMatchObject({
      mediaType: "application/json",
    });
    const requestId = `apple-store-listing:${r.id}`;
    const snapshots = await sql`
      SELECT id FROM store_listing_snapshots
      WHERE application_id=${applicationId} AND request_id=${requestId}`;
    const evidence = await sql`
      SELECT id FROM evidence_records
      WHERE application_id=${applicationId} AND causation_id=${r.id}`;
    const receipts = await sql`
      SELECT id FROM raw_artifacts
      WHERE application_id=${applicationId} AND causation_id=${r.id}
        AND stream='listing-screenshot-receipts'`;
    expect(snapshots).toEqual([]);
    expect(evidence).toEqual([]);
    expect(receipts).toHaveLength(1);
  });
  it("refuses missing storage and foreign application bindings before upstream reads", async () => {
    const h = harness();
    await expect(h.execute(run(), false)).rejects.toThrow(/blob storage/);
    await expect(
      h.execute({ ...run(), applicationId: otherApplicationId }),
    ).rejects.toThrow(/connection/i);
    expect(h.apiFetch).not.toHaveBeenCalled();
    expect(h.put).not.toHaveBeenCalled();
  });
}
