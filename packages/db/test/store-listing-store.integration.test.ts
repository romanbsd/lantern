import {
  EvidenceIdSchema,
  IdempotencyKeySchema,
  OpportunityIdSchema,
} from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PostgresStoreListingStore,
  StoreListingConflictError,
  StoreListingNotFoundError,
} from "../src/store-listing-store.js";
import { canonicalSha256 } from "../src/canonical-json.js";
import { PostgresCustomerVoiceStore } from "../src/customer-voice-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("store listing PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_store_listing_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "91919191-9191-4191-8191-919191919191";
  const otherApplicationId = "92929292-9292-4292-8292-929292929292";
  const evidenceId = EvidenceIdSchema.parse(
    "22222222-2222-4222-8222-222222222222",
  );
  const otherEvidenceId = EvidenceIdSchema.parse(
    "23232323-2323-4232-8232-232323232323",
  );
  const opportunityId = OpportunityIdSchema.parse(
    "33333333-3333-4333-8333-333333333333",
  );
  const screenshotArtifactId = "34343434-3434-4434-8434-343434343434";
  const reviewConnectionId = randomUUID();
  const screenshotBytes = "image-bytes";
  const screenshotSha256 = createHash("sha256")
    .update(screenshotBytes)
    .digest("hex");
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    const setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const directory = new URL("../migrations/", import.meta.url);
    const source = readdirSync(directory)
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) => readFileSync(new URL(name, directory), "utf8"))
      .join("\n");
    await setup.unsafe(source);
    await setup`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'listing-app', 'Listing App', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'listing-other', 'Other App', 'active', 1000000)`;
    await setup`INSERT INTO integration_connections (id, company_id, application_id, scope, provider, display_name, capabilities, granted_scopes, account_identity, manifest_revision, created_by)
      VALUES (${reviewConnectionId}, ${companyId}, ${applicationId}, 'application', 'google-play-console', 'Review readiness fixture', '["evidence.collect.customer_voice"]', '["https://www.googleapis.com/auth/androidpublisher"]', 'applications/com.example.spore', 'fixture', 'fixture')`;
    await setup`INSERT INTO evidence_records
      (application_id, id, company_id, source, observed_at, content,
       content_sha256, confidence, sensitivity, trace_id, created_by_kind,
       created_by_id)
      VALUES
      (${applicationId}, ${evidenceId}, ${companyId}, 'google-play',
       '2026-09-06T08:00:00.000Z', '{"listing":"v1"}', ${"a".repeat(64)},
       1, 'internal', ${evidenceId}, 'service', 'play-adapter'),
      (${otherApplicationId}, ${otherEvidenceId}, ${companyId}, 'google-play',
       '2026-09-06T08:00:00.000Z', '{"listing":"other"}', ${"b".repeat(64)},
       1, 'internal', ${otherEvidenceId}, 'service', 'play-adapter')`;
    await setup`INSERT INTO opportunities
      (application_id, id, observed_at, specification)
      VALUES (${applicationId}, ${opportunityId}, '2026-09-06T08:00:00.000Z',
        '{"topic":"store conversion"}')`;
    await setup`INSERT INTO raw_artifacts (
      application_id, id, company_id, provider, stream, source_id, media_type,
      encoding, content, content_sha256, byte_size, collected_at, sensitivity,
      provenance, trace_id, created_by_kind, created_by_id
    ) VALUES (
      ${applicationId}, ${screenshotArtifactId}, ${companyId}, 'google-play',
      'listing-screenshot', 'phone-1', 'image/png', 'utf8', ${screenshotBytes},
      ${screenshotSha256}, ${Buffer.byteLength(screenshotBytes)},
      '2026-09-06T08:00:00.000Z', 'internal', '[]',
      ${screenshotArtifactId}, 'service', 'play-adapter'
    )`;
    await setup.end({ timeout: 5 });
    sql = postgres(databaseUrl, {
      max: 4,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("versions snapshots, computes exact proposals, and marks stale analysis", async () => {
    const store = new PostgresStoreListingStore(sql);
    const first = await store.recordSnapshot(
      applicationId,
      snapshotInput("snapshot-request-001", "revision-1", "Mindful routines"),
      "collector",
    );
    expect(first).toMatchObject({
      applicationId,
      version: 1,
      evidenceIds: [evidenceId],
    });
    await expect(
      store.requireSnapshot(applicationId, first.id),
    ).resolves.toEqual(first);
    await expect(
      store.requireSnapshot(otherApplicationId, first.id),
    ).rejects.toBeInstanceOf(StoreListingNotFoundError);
    await expect(
      store.recordSnapshot(
        applicationId,
        snapshotInput("snapshot-request-001", "revision-reused", "Changed"),
        "collector",
      ),
    ).rejects.toThrow(/reused with different input/);
    await expect(
      store.recordSnapshot(
        applicationId,
        {
          ...snapshotInput(
            "snapshot-request-same-revision",
            "revision-1",
            "Mindful routines",
          ),
          evidenceIds: [otherEvidenceId],
        },
        "collector",
      ),
    ).rejects.toThrow(/evidence must belong to the application/);

    const proposal = await store.createProposal(
      applicationId,
      {
        requestId: IdempotencyKeySchema.parse("proposal-request-001"),
        platform: "google_play",
        externalAppId: "com.example.spore",
        expectedBaseRevisionSha256: first.revisionSha256,
        evidenceIds: [evidenceId],
        opportunityIds: [opportunityId],
        targetContent: listingContent("A mindful daily routine"),
      },
      "operator-1",
    );
    expect(proposal).toMatchObject({
      status: "current",
      baseSnapshotId: first.id,
      evidenceIds: [evidenceId],
      opportunityIds: [opportunityId],
      diff: [
        {
          type: "CHANGE",
          path: ["localizations", 0, "subtitle"],
          oldValue: "Mindful routines",
          value: "A mindful daily routine",
        },
      ],
    });

    const second = await store.recordSnapshot(
      applicationId,
      snapshotInput("snapshot-request-002", "revision-2", "Provider changed"),
      "collector",
    );
    expect(second.version).toBe(2);
    await expect(
      store.requireCurrentProposal(applicationId, proposal.id),
    ).rejects.toThrow(/proposal is stale/);
    await expect(
      store.createProposal(
        applicationId,
        {
          requestId: IdempotencyKeySchema.parse("proposal-request-stale"),
          platform: "google_play",
          externalAppId: "com.example.spore",
          expectedBaseRevisionSha256: first.revisionSha256,
          evidenceIds: [evidenceId],
          opportunityIds: [],
          targetContent: listingContent("Another proposal"),
        },
        "operator-1",
      ),
    ).rejects.toThrow(/changed after analysis/);
    await expect(store.listProposals(applicationId)).resolves.toEqual([
      expect.objectContaining({ id: proposal.id, status: "stale" }),
    ]);
  });

  it("reads the highest scoped listing version even when it was collected earlier", async () => {
    const store = new PostgresStoreListingStore(sql);
    const externalAppId = `com.example.backdated${randomBytes(4).toString("hex")}`;
    const firstInput = {
      ...snapshotInput(
        randomUUID(),
        "revision-currently-collected",
        "Recent capture",
      ),
      platform: "apple_app_store" as const,
      externalAppId,
      collectedAt: "2026-09-08T10:00:00.000Z",
    };
    const newerInput = {
      ...snapshotInput(
        randomUUID(),
        "revision-higher-version",
        "Backdated capture",
      ),
      platform: "apple_app_store" as const,
      externalAppId,
      collectedAt: "2020-01-01T00:00:00.000Z",
    };
    const first = await store.recordSnapshot(
      applicationId,
      firstInput,
      "collector",
    );
    const newer = await store.recordSnapshot(
      applicationId,
      newerInput,
      "collector",
    );
    expect(newer.version).toBe(first.version + 1);
    expect(Date.parse(newer.collectedAt)).toBeLessThan(
      Date.parse(first.collectedAt),
    );

    await expect(
      store.latestSnapshot(applicationId, "apple_app_store", externalAppId),
    ).resolves.toEqual(newer);
    await expect(
      store.latestSnapshot(
        otherApplicationId,
        "apple_app_store",
        externalAppId,
      ),
    ).resolves.toBeNull();
    await expect(
      store.latestSnapshot(applicationId, "google_play", externalAppId),
    ).resolves.toBeNull();
  });

  it("finds the latest version beyond the dashboard history page", async () => {
    const store = new PostgresStoreListingStore(sql);
    const externalAppId = `com.example.history${randomBytes(4).toString("hex")}`;
    const content = listingContent("Long listing history");
    const historyIds = Array.from({ length: 501 }, () => randomUUID());
    const inserted = await sql<Array<{ id: string }>>`
      INSERT INTO store_listing_snapshots (
        application_id, id, platform, external_app_id, version,
        source_revision, revision_sha256, content, source_updated_at,
        collected_at, request_sha256, request_id, created_by
      )
      SELECT
        ${applicationId}, history.id,
        'google_play', ${externalAppId}, history.version,
        'history-revision-' || history.version,
        repeat(md5('history-revision-sha-' || history.version), 2), ${sql.json(content)},
        NULL, CASE WHEN history.version = 501
          THEN '2019-01-01T00:00:00.000Z'::timestamptz
          ELSE '2020-01-01T00:00:00.000Z'::timestamptz END,
        repeat(md5('history-request-sha-' || history.version), 2),
        'history-request-' || history.version, 'fixture'
      FROM unnest(${historyIds}::uuid[]) WITH ORDINALITY AS history(id, version)
      RETURNING id::text
    `;
    expect(inserted).toHaveLength(501);
    await sql`
      INSERT INTO store_listing_snapshot_evidence
        (application_id, snapshot_id, evidence_id)
      SELECT ${applicationId}, history.id, ${evidenceId}
        FROM unnest(${historyIds}::uuid[]) AS history(id)
    `;

    const historyPage = await store.listSnapshots(applicationId, {
      platform: "google_play",
      externalAppId,
    });
    expect(historyPage).toHaveLength(500);
    expect(historyPage.some(({ id }) => id === historyIds[500])).toBe(false);
    await expect(
      store.latestSnapshot(applicationId, "google_play", externalAppId),
    ).resolves.toMatchObject({ id: historyIds[500], version: 501 });
  });

  it("rejects cross-application evidence and serializes concurrent versions", async () => {
    const store = new PostgresStoreListingStore(sql);
    await expect(
      store.recordSnapshot(
        applicationId,
        {
          ...snapshotInput(
            "snapshot-request-crossed",
            "revision-crossed",
            "Crossed",
          ),
          evidenceIds: [otherEvidenceId],
        },
        "collector",
      ),
    ).rejects.toBeInstanceOf(StoreListingConflictError);

    const invalidScreenshot = snapshotInput(
      "snapshot-request-bad-image",
      "revision-bad-image",
      "Bad image",
    );
    Object.assign(invalidScreenshot.content, {
      screenshots: [
        {
          locale: "en-US",
          artifactId: screenshotArtifactId,
          deviceClass: "phone",
          position: 0,
          contentSha256: "f".repeat(64),
        },
      ],
    });
    await expect(
      store.recordSnapshot(applicationId, invalidScreenshot, "collector"),
    ).rejects.toThrow(/match application artifact digests/);

    const screenshotSnapshot = snapshotInput(
      "snapshot-request-image",
      "revision-image",
      "With image",
    );
    Object.assign(screenshotSnapshot.content, {
      screenshots: [
        {
          locale: "en-US",
          artifactId: screenshotArtifactId,
          deviceClass: "phone",
          position: 0,
          contentSha256: screenshotSha256,
        },
      ],
    });
    await expect(
      store.recordSnapshot(applicationId, screenshotSnapshot, "collector"),
    ).resolves.toMatchObject({ version: 3 });

    const [third, fourth] = await Promise.all([
      store.recordSnapshot(
        applicationId,
        snapshotInput("snapshot-request-003", "revision-3", "Third"),
        "collector",
      ),
      store.recordSnapshot(
        applicationId,
        snapshotInput("snapshot-request-004", "revision-4", "Fourth"),
        "collector",
      ),
    ]);
    expect([third.version, fourth.version].sort()).toEqual([4, 5]);
    await expect(
      sql`UPDATE store_listing_snapshots SET source_revision = 'rewritten'
           WHERE application_id = ${applicationId} AND id = ${third.id}`,
    ).rejects.toThrow(/snapshots rows are immutable/);
    const proposals = await store.listProposals(applicationId);
    const proposalId = proposals[0]?.id;
    expect(proposalId).toBeDefined();
    if (!proposalId) {
      throw new Error("Expected a store listing proposal");
    }
    await expect(
      sql`UPDATE store_listing_proposals SET created_by = 'rewritten'
           WHERE application_id = ${applicationId} AND id = ${proposalId}`,
    ).rejects.toThrow(/proposals rows are immutable/);
  });

  it("atomically records collector evidence with its snapshot", async () => {
    const store = new PostgresStoreListingStore(sql);
    const collectedEvidenceId = EvidenceIdSchema.parse(
      "25252525-2525-4252-8252-252525252525",
    );
    const snapshot = await store.recordCollectedSnapshot(
      applicationId,
      listingEvidence(collectedEvidenceId),
      {
        ...snapshotInput("snapshot-request-collected", "mcp-revision", "MCP"),
        evidenceIds: [collectedEvidenceId],
      },
      "google-play-mcp-collector",
    );

    expect(snapshot.evidenceIds).toEqual([collectedEvidenceId]);
    const persisted = await sql<Array<{ count: number }>>`
      SELECT count(*)::int AS count
        FROM evidence_records
       WHERE application_id = ${applicationId}
         AND id = ${collectedEvidenceId}
    `;
    expect(persisted[0]?.count).toBe(1);
  });

  it("rolls back collector evidence when snapshot validation fails", async () => {
    const store = new PostgresStoreListingStore(sql);
    const rolledBackEvidenceId = EvidenceIdSchema.parse(
      "26262626-2626-4262-8262-262626262626",
    );
    const invalid = snapshotInput(
      "snapshot-request-collected-invalid",
      "mcp-invalid",
      "MCP",
    );
    Object.assign(invalid.content, {
      screenshots: [
        {
          locale: "en-US",
          artifactId: "27272727-2727-4272-8272-272727272727",
          deviceClass: "phone",
          position: 0,
          contentSha256: "f".repeat(64),
        },
      ],
    });

    await expect(
      store.recordCollectedSnapshot(
        applicationId,
        listingEvidence(rolledBackEvidenceId),
        { ...invalid, evidenceIds: [rolledBackEvidenceId] },
        "google-play-mcp-collector",
      ),
    ).rejects.toThrow(/artifact/i);
    const persisted = await sql<Array<{ count: number }>>`
      SELECT count(*)::int AS count
        FROM evidence_records
       WHERE application_id = ${applicationId}
         AND id = ${rolledBackEvidenceId}
    `;
    expect(persisted[0]?.count).toBe(0);
  });

  async function imageArtifact(
    overrides: {
      id?: string;
      mediaType?: string;
      byteSize?: number;
      sensitivity?: string;
      application?: string;
      sha256?: string;
    } = {},
  ) {
    const id = overrides.id ?? randomUUID();
    await sql`INSERT INTO raw_artifacts (
      application_id,id,company_id,provider,stream,source_id,media_type,
      encoding,content,content_sha256,byte_size,collected_at,sensitivity,
      provenance,trace_id,created_by_kind,created_by_id
    ) VALUES (
      ${overrides.application ?? applicationId},${id},${companyId},'google-play',
      'listing-screenshot',${id},${overrides.mediaType ?? "image/png"},'utf8',
      ${screenshotBytes},${overrides.sha256 ?? screenshotSha256},${overrides.byteSize ?? screenshotBytes.length},
      '2026-09-06T08:00:00Z',${overrides.sensitivity ?? "internal"}::data_sensitivity,
      '[]',${id},'service','play-adapter'
    )`;
    return {
      locale: "en-US",
      artifactId: id,
      deviceClass: "phone",
      position: 0,
      contentSha256: screenshotSha256,
    };
  }

  it.each([
    { mediaType: "application/json" },
    { mediaType: "image/svg+xml" },
    { byteSize: 0 },
    { sensitivity: "restricted" },
    { sensitivity: "confidential" },
    { application: otherApplicationId },
  ])(
    "refuses unsafe screenshot metadata on snapshots and proposals: %j",
    async (overrides) => {
      const store = new PostgresStoreListingStore(sql);
      const image = await imageArtifact(overrides);
      const input = snapshotInput(randomUUID(), randomUUID(), "Image checks");
      input.externalAppId = `com.example.case${randomBytes(4).toString("hex")}`;
      await expect(
        store.recordSnapshot(
          applicationId,
          {
            ...input,
            content: { ...input.content, screenshots: [image] },
          },
          "collector",
        ),
      ).rejects.toBeInstanceOf(StoreListingConflictError);
      const base = await store.recordSnapshot(
        applicationId,
        input,
        "collector",
      );
      await expect(
        store.createProposal(
          applicationId,
          {
            requestId: IdempotencyKeySchema.parse(randomUUID()),
            platform: base.platform,
            externalAppId: base.externalAppId,
            expectedBaseRevisionSha256: base.revisionSha256,
            evidenceIds: [evidenceId],
            opportunityIds: [],
            targetContent: { ...base.content, screenshots: [image] },
          },
          "operator",
        ),
      ).rejects.toBeInstanceOf(StoreListingConflictError);
      expect(
        await store.listSnapshots(applicationId, {
          externalAppId: base.externalAppId,
        }),
      ).toHaveLength(1);
    },
  );

  it.each(["base", "target"] as const)(
    "rehydrates %s assets at consumption while retaining proposal history",
    async (side) => {
      const store = new PostgresStoreListingStore(sql);
      const image = await imageArtifact({
        mediaType: "image/jpeg",
        sensitivity: "public",
      });
      const input = snapshotInput(randomUUID(), randomUUID(), "Before");
      input.externalAppId = `com.example.case${randomBytes(4).toString("hex")}`;
      const base = await store.recordSnapshot(
        applicationId,
        {
          ...input,
          content: {
            ...input.content,
            screenshots: side === "base" ? [image] : [],
          },
        },
        "collector",
      );
      const targetContent = {
        ...listingContent("After"),
        screenshots: side === "target" ? [image] : [],
      };
      const proposal = await store.createProposal(
        applicationId,
        {
          requestId: IdempotencyKeySchema.parse(randomUUID()),
          platform: base.platform,
          externalAppId: base.externalAppId,
          expectedBaseRevisionSha256: base.revisionSha256,
          evidenceIds: [evidenceId],
          opportunityIds: [],
          targetContent,
        },
        "operator",
      );
      await expect(
        store.requireCurrentProposal(applicationId, proposal.id),
      ).resolves.toEqual(proposal);
      await sql`DELETE FROM raw_artifacts WHERE application_id = ${applicationId} AND id = ${image.artifactId}`;
      await expect(
        store.requireCurrentProposal(applicationId, proposal.id),
      ).rejects.toBeInstanceOf(StoreListingConflictError);
      expect(
        (await store.listProposals(applicationId)).find(
          (item) => item.id === proposal.id,
        ),
      ).toEqual(proposal);
      await expect(
        store.requireCurrentProposal(otherApplicationId, proposal.id),
      ).rejects.toThrow(/not found/);
      // Creation must validate base assets too, even when the target removes them.
      if (side === "base") {
        await expect(
          store.createProposal(
            applicationId,
            {
              requestId: IdempotencyKeySchema.parse(randomUUID()),
              platform: base.platform,
              externalAppId: base.externalAppId,
              expectedBaseRevisionSha256: base.revisionSha256,
              evidenceIds: [evidenceId],
              opportunityIds: [],
              targetContent,
            },
            "operator",
          ),
        ).rejects.toBeInstanceOf(StoreListingConflictError);
      }
    },
  );

  it.each([
    { sha256: "f".repeat(64) },
    { mediaType: "text/html" },
    { sensitivity: "restricted" },
    { byteSize: 0 },
  ])(
    "rechecks current artifact metadata rather than trusting the historical proposal: %j",
    async (overrides) => {
      const store = new PostgresStoreListingStore(sql);
      const image = await imageArtifact();
      const input = snapshotInput(randomUUID(), randomUUID(), "Before");
      input.externalAppId = `com.example.case${randomBytes(4).toString("hex")}`;
      const base = await store.recordSnapshot(
        applicationId,
        {
          ...input,
          content: { ...input.content, screenshots: [image] },
        },
        "collector",
      );
      const proposal = await store.createProposal(
        applicationId,
        {
          requestId: IdempotencyKeySchema.parse(randomUUID()),
          platform: base.platform,
          externalAppId: base.externalAppId,
          expectedBaseRevisionSha256: base.revisionSha256,
          evidenceIds: [evidenceId],
          opportunityIds: [],
          targetContent: {
            ...base.content,
            localizations: listingContent("After").localizations,
          },
        },
        "operator",
      );
      await sql`DELETE FROM raw_artifacts WHERE application_id = ${applicationId} AND id = ${image.artifactId}`;
      await imageArtifact({ ...overrides, id: image.artifactId });
      await expect(
        store.requireCurrentProposal(applicationId, proposal.id),
      ).rejects.toBeInstanceOf(StoreListingConflictError);
    },
  );

  it.each(["expired", "confidential", "restricted"])(
    "refuses %s evidence before creating a proposal but retains the historical snapshot",
    async (kind) => {
      const f = await readinessFixture();
      const id = f.base.evidenceIds[0]!;
      if (kind === "expired")
        await sql`UPDATE evidence_records SET expires_at = clock_timestamp() - interval '1 second' WHERE application_id = ${applicationId} AND id = ${id}`;
      else
        await sql`UPDATE evidence_records SET sensitivity = ${kind} WHERE application_id = ${applicationId} AND id = ${id}`;
      await expect(f.create()).rejects.toBeInstanceOf(
        StoreListingConflictError,
      );
      expect(await f.store.listProposals(applicationId)).not.toContainEqual(
        expect.objectContaining({ baseSnapshotId: f.base.id }),
      );
      expect(await f.store.requireSnapshot(applicationId, f.base.id)).toEqual(
        f.base,
      );
    },
  );

  it("rechecks expiry without rewriting history or treating an idempotent receipt as current authority", async () => {
    const f = await readinessFixture();
    const proposal = await f.create();
    await expect(
      f.store.requireCurrentProposal(applicationId, proposal.id),
    ).resolves.toEqual(proposal);
    await sql`UPDATE evidence_records SET expires_at = clock_timestamp() - interval '1 second' WHERE application_id = ${applicationId} AND id = ${f.base.evidenceIds[0]!}`;
    await expect(
      f.store.requireCurrentProposal(applicationId, proposal.id),
    ).rejects.toBeInstanceOf(StoreListingConflictError);
    expect(await f.create()).toEqual(proposal);
    expect(await f.store.listProposals(applicationId)).toContainEqual(proposal);
    expect(await f.store.requireSnapshot(applicationId, f.base.id)).toEqual(
      f.base,
    );
  });

  it("refuses a no-op before paying for evidence readiness checks", async () => {
    const f = await readinessFixture();
    await sql`UPDATE evidence_records SET expires_at = clock_timestamp() - interval '1 second' WHERE application_id = ${applicationId} AND id = ${f.base.evidenceIds[0]!}`;
    await expect(
      f.create({ targetContent: listingContent("Before") }),
    ).rejects.toThrow("Store listing proposal must change the current listing");
  });

  it("does not let a proposal omit unusable evidence in its immutable base", async () => {
    const f = await readinessFixture(undefined, [evidenceId]);
    const proposal = await f.create();
    await sql`UPDATE evidence_records SET expires_at = clock_timestamp() - interval '1 second' WHERE application_id = ${applicationId} AND id = ${f.base.evidenceIds[0]!}`;
    await expect(
      f.store.requireCurrentProposal(applicationId, proposal.id),
    ).rejects.toBeInstanceOf(StoreListingConflictError);
    await expect(
      f.create({ requestId: IdempotencyKeySchema.parse(randomUUID()) }),
    ).rejects.toBeInstanceOf(StoreListingConflictError);
  });

  it.each([
    "customer_voice:google-play-console:app_review",
    "social_listening:mastodon:mention",
  ])("refuses unmaterialized %s evidence", async (source) => {
    const [id] = await readinessEvidence();
    await sql`UPDATE evidence_records SET source = ${source} WHERE application_id = ${applicationId} AND id = ${id!}`;
    const f = await readinessFixture([id!]);
    await expect(f.create()).rejects.toBeInstanceOf(StoreListingConflictError);
  });

  it("hydrates maximum-size base and proposal citation sets, including a late batch", async () => {
    const baseIds = await readinessEvidence(500),
      proposalIds = await readinessEvidence(500);
    const f = await readinessFixture(baseIds, proposalIds);
    const proposal = await f.create();
    expect(proposal.evidenceIds).toHaveLength(500);
    await expect(
      f.store.requireCurrentProposal(applicationId, proposal.id),
    ).resolves.toEqual(proposal);
    await sql`UPDATE evidence_records SET sensitivity = 'restricted' WHERE application_id = ${applicationId} AND id = ${proposalIds[499]!}`;
    await expect(
      f.store.requireCurrentProposal(applicationId, proposal.id),
    ).rejects.toBeInstanceOf(StoreListingConflictError);
    await expect(
      f.create({ requestId: IdempotencyKeySchema.parse(randomUUID()) }),
    ).rejects.toBeInstanceOf(StoreListingConflictError);
  });

  it("refuses corrected customer evidence but accepts the current replacement without altering old proposals", async () => {
    const voice = new PostgresCustomerVoiceStore(sql);
    const original = reviewState(
      randomBytes(32).toString("hex"),
      "2026-10-01T00:00:00Z",
    );
    await voice.recordItem(original);
    const f = await readinessFixture(undefined, [
      EvidenceIdSchema.parse(original.evidence.id),
    ]);
    const old = await f.create();
    const replacement = reviewState(
      original.externalKeySha256,
      "2026-10-02T00:00:00Z",
    );
    await voice.recordItem(replacement);
    await expect(
      f.store.requireCurrentProposal(applicationId, old.id),
    ).rejects.toBeInstanceOf(StoreListingConflictError);
    const current = await f.create({
      requestId: IdempotencyKeySchema.parse(randomUUID()),
      evidenceIds: [EvidenceIdSchema.parse(replacement.evidence.id)],
    });
    await expect(
      f.store.requireCurrentProposal(applicationId, current.id),
    ).resolves.toEqual(current);
    expect(await f.store.listProposals(applicationId)).toContainEqual(old);
  });

  it("privacy deletion and suppressed recollection cannot restore proposal authority", async () => {
    const voice = new PostgresCustomerVoiceStore(sql);
    const original = reviewState(
      randomBytes(32).toString("hex"),
      "2026-10-01T00:00:00Z",
    );
    await voice.recordItem(original);
    const f = await readinessFixture(undefined, [
      EvidenceIdSchema.parse(original.evidence.id),
    ]);
    const proposal = await f.create();
    await voice.requestPrivacyAction({
      companyId,
      applicationId,
      requestedBy: "operator",
      request: {
        requestId: IdempotencyKeySchema.parse(randomUUID()),
        evidenceId: original.evidence.id,
        action: "delete",
        reason: "Requested erasure",
      },
    });
    await expect(
      voice.recordItem(
        reviewState(original.externalKeySha256, "2026-10-03T00:00:00Z"),
      ),
    ).resolves.toBe("suppressed");
    await expect(
      f.store.requireCurrentProposal(applicationId, proposal.id),
    ).rejects.toBeInstanceOf(StoreListingConflictError);
    await expect(
      f.create({ requestId: IdempotencyKeySchema.parse(randomUUID()) }),
    ).rejects.toBeInstanceOf(StoreListingConflictError);
    expect(await f.store.listProposals(applicationId)).toContainEqual(proposal);
  });

  async function readinessEvidence(
    count = 1,
  ): Promise<ReturnType<typeof EvidenceIdSchema.parse>[]> {
    const ids = Array.from({ length: count }, () =>
      EvidenceIdSchema.parse(randomUUID()),
    );
    const content = { fixture: "listing-readiness" };
    await sql`INSERT INTO evidence_records
      (application_id, id, company_id, source, observed_at, content, content_sha256, confidence, sensitivity, trace_id, created_by_kind, created_by_id)
      SELECT ${applicationId}::uuid, id, ${companyId}::uuid, 'fixture:listing-readiness', clock_timestamp() - interval '1 day', ${sql.json(content)}, ${canonicalSha256(content)}, 1, 'internal', id, 'service', 'fixture'
      FROM unnest(${ids}::uuid[]) AS id`;
    return ids;
  }

  async function readinessFixture(
    baseIds?: ReturnType<typeof EvidenceIdSchema.parse>[],
    proposedIds?: ReturnType<typeof EvidenceIdSchema.parse>[],
  ) {
    const store = new PostgresStoreListingStore(sql);
    const base = await store.recordSnapshot(
      applicationId,
      {
        ...snapshotInput(randomUUID(), randomUUID(), "Before"),
        externalAppId: `com.example.case${randomBytes(4).toString("hex")}`,
        evidenceIds: baseIds ?? (await readinessEvidence()),
      },
      "collector",
    );
    const input = {
      requestId: IdempotencyKeySchema.parse(randomUUID()),
      platform: base.platform,
      externalAppId: base.externalAppId,
      expectedBaseRevisionSha256: base.revisionSha256,
      evidenceIds: proposedIds ?? base.evidenceIds.slice(),
      opportunityIds: [],
      targetContent: listingContent("After"),
    };
    const create = (overrides: Partial<typeof input> = {}) =>
      store.createProposal(
        applicationId,
        { ...input, ...overrides },
        "operator",
      );
    return { store, base, create };
  }

  function reviewState(key: string, updatedAt: string) {
    const externalKeySha256 = key;
    const content = {
      kind: "customer_voice",
      schemaVersion: "1.0.0",
      sourceKind: "app_review",
      provider: "google-play-console",
      externalKeySha256,
      lifecycle: "active",
      rating: 3,
      locale: "en",
      text: "Author-free review fixture",
      redactions: {},
      untrusted: true,
    };
    const evidence: Evidence = {
      ...listingEvidence(randomUUID()),
      source: "customer_voice:google-play-console:app_review",
      observedAt: updatedAt,
      content,
      contentSha256: canonicalSha256(content),
    };
    return {
      companyId,
      applicationId,
      provider: "google-play-console",
      stream: "customer_voice.app_review.readiness",
      connectionId: reviewConnectionId,
      externalKeySha256,
      evidence,
      lifecycle: "active" as const,
      sourceUpdatedAt: updatedAt,
      seenAt: updatedAt,
    };
  }

  function snapshotInput(
    requestId: string,
    sourceRevision: string,
    subtitle: string,
  ) {
    return {
      requestId: IdempotencyKeySchema.parse(requestId),
      platform: "google_play" as const,
      externalAppId: "com.example.spore",
      sourceRevision,
      sourceUpdatedAt: "2026-09-06T08:00:00.000Z",
      collectedAt: "2026-09-06T09:00:00.000Z",
      evidenceIds: [evidenceId],
      content: listingContent(subtitle),
    };
  }

  function listingContent(subtitle: string) {
    return {
      defaultLocale: "en-US",
      localizations: [
        {
          locale: "en-US",
          name: "Spore",
          subtitle,
          shortDescription: null,
          fullDescription: "Build a consistent routine.",
          promotionalText: null,
          keywords: ["routine"],
          releaseNotes: null,
        },
      ],
      screenshots: [],
      rating: { average: 4.5, count: 20 },
      reviews: [],
    };
  }

  function listingEvidence(id: string): Evidence {
    const content = {
      kind: "store_listing_snapshot",
      platform: "google_play",
      externalAppId: "com.example.spore",
    };
    return parseCompanyDefinition<Evidence>("Evidence", {
      id,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-06T09:00:00.000Z",
      createdBy: { kind: "service", id: "google-play-mcp-collector" },
      traceId: "28282828-2828-4282-8282-282828282828",
      causationId: null,
      correlationId: null,
      provenance: [],
      source: "google-play-mcp:store-listing",
      observedAt: "2026-09-06T09:00:00.000Z",
      content,
      contentSha256: canonicalSha256(content),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
  }
}
