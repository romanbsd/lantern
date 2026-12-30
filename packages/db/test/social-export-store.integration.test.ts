import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import {
  ApplicationConfigurationSchema,
  AssetReviewRequestSchema,
  SocialExportPackageRequestSchema,
  SocialManualPublicationRequestSchema,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgresAssetApprovalStore } from "../src/asset-approval-store.js";
import { PostgresAssetReviewStore } from "../src/asset-review-store.js";
import {
  PostgresSocialExportStore,
  SocialConstraintPackNotFoundError,
  SocialExportConflictError,
  SocialExportNotFoundError,
  SocialExportValidationError,
} from "../src/social-export-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("social export PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_social_export_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1";
  const applicationId = "31313131-3131-4313-8313-313131313131";
  const otherApplicationId = "32323232-3232-4323-8323-323232323232";
  const thirdApplicationId = "33333333-3333-4333-8333-333333333333";
  const campaignId = "34343434-3434-4343-8343-343434343434";
  const otherCampaignId = "35353535-3535-4353-8353-353535353535";
  const thirdCampaignId = "36363636-3636-4363-8363-363636363636";
  const deliverableId = "37373737-3737-4373-8373-373737373737";
  const otherDeliverableId = "38383838-3838-4383-8383-383838383838";
  const thirdDeliverableId = "39393939-3939-4393-8393-393939393939";
  const webDeliverableId = "3a3a3a3a-3a3a-4a3a-8a3a-3a3a3a3a3a3a";
  const experimentId = "3b3b3b3b-3b3b-4b3b-8b3b-3b3b3b3b3b3b";
  const otherExperimentId = "3c3c3c3c-3c3c-4c3c-8c3c-3c3c3c3c3c3c";
  const thirdExperimentId = "3d3d3d3d-3d3d-4d3d-8d3d-3d3d3d3d3d3d";
  const hypothesisId = "3e3e3e3e-3e3e-4e3e-8e3e-3e3e3e3e3e3e";
  const assetId = "3f3f3f3f-3f3f-4f3f-8f3f-3f3f3f3f3f3f";
  const otherAssetId = "4a4a4a4a-4a4a-4a4a-8a4a-4a4a4a4a4a4a";
  const thirdAssetId = "4b4b4b4b-4b4b-4b4b-8b4b-4b4b4b4b4b4b";
  const unapprovedAssetId = "4c4c4c4c-4c4c-4c4c-8c4c-4c4c4c4c4c4c";
  const evidenceId = "4d4d4d4d-4d4d-4d4d-8d4d-4d4d4d4d4d4d";
  const otherEvidenceId = "4e4e4e4e-4e4e-4e4e-8e4e-4e4e4e4e4e4e";
  const thirdEvidenceId = "4f4f4f4f-4f4f-4f4f-8f4f-4f4f4f4f4f4f";
  const checksum = "a".repeat(64);
  const otherChecksum = "b".repeat(64);
  const thirdChecksum = "c".repeat(64);
  const configuration = ApplicationConfigurationSchema.parse({
    productSummary: "An evidence-led social packaging application.",
    contentReviewPolicy: {
      requiredReviewers: { low: 1, medium: 1, high: 2 },
      modelReviewRequiredFor: [],
    },
    locales: { primary: "en-US", supported: ["en-US", "de-DE"] },
  });
  const policyRevision = canonicalSha256(configuration.contentReviewPolicy);
  let sql: ReturnType<typeof postgres>;
  let store: PostgresSocialExportStore;
  let reviewStore: PostgresAssetReviewStore;
  const revisionIds = new Map<string, string>();
  const approvalIds = new Map<string, string>();

  beforeAll(async () => {
    const setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const source = readdirSync(new URL("../migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
      )
      .join("\n");
    await setup.unsafe(source);
    await setup`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'social-company', 'Social Company', 'active')
    `;
    await setup`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${applicationId}, ${companyId}, 'spore-app', 'Spore', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'mycologist-app', 'Mycologist', 'active', 1000000),
        (${thirdApplicationId}, ${companyId}, 'moss-app', 'Moss', 'active', 1000000)
    `;
    for (const appId of [
      applicationId,
      otherApplicationId,
      thirdApplicationId,
    ]) {
      await setup`
        INSERT INTO application_configurations (application_id, configuration)
        VALUES (${appId}, ${setup.json(configuration)})
      `;
      await setup`
        INSERT INTO application_controls
          (application_id, external_actions_enabled, publishing_enabled)
        VALUES (${appId}, false, false)
      `;
    }
    for (const [appId, campId] of [
      [applicationId, campaignId],
      [otherApplicationId, otherCampaignId],
      [thirdApplicationId, thirdCampaignId],
    ] as const) {
      await setup`
        INSERT INTO campaigns
          (application_id, id, name, status, brief, created_by)
        VALUES
          (${appId}, ${campId}, 'Social launch', 'active',
           ${setup.json({
             objective: "Reach growers",
             audience: "Growers",
             message: "Calm first grow",
             offer: null,
             constraints: [],
           })}, 'operator-1')
      `;
    }
    for (const [appId, campId, delId, channel] of [
      [applicationId, campaignId, deliverableId, "social"],
      [applicationId, campaignId, webDeliverableId, "web"],
      [otherApplicationId, otherCampaignId, otherDeliverableId, "social"],
      [thirdApplicationId, thirdCampaignId, thirdDeliverableId, "social"],
    ] as const) {
      await setup`
        INSERT INTO campaign_deliverables
          (application_id, id, campaign_id, name, channel, format, brief, risk,
           distribution, target_metric)
        VALUES
          (${appId}, ${delId}, ${campId}, 'Social post', ${channel}, 'post',
           'Approved social copy', 'low',
           ${setup.json({
             destination: "https://spore.example/grow",
             locale: "en-US",
             scheduledAt: null,
             notes: "",
           })},
           ${setup.json({
             metricKey: "social_reach",
             direction: "increase",
             baseline: 0.1,
             target: 0.2,
             unit: "ratio",
           })})
      `;
    }
    for (const [appId, expId, hypId] of [
      [applicationId, experimentId, hypothesisId],
      [otherApplicationId, otherExperimentId, hypothesisId],
      [thirdApplicationId, thirdExperimentId, hypothesisId],
    ] as const) {
      await setup`INSERT INTO hypotheses (application_id, id, specification)
        VALUES (${appId}, ${hypId}, '{}')`;
      await setup`INSERT INTO experiments
        (application_id, id, hypothesis_id, title, status, specification)
        VALUES (${appId}, ${expId}, ${hypId}, 'Social experiment', 'approved', '{}')`;
    }
    for (const [appId, assetKey, expId, risk, contentHash, status] of [
      [
        applicationId,
        assetId,
        experimentId,
        "low",
        checksum,
        "pending_approval",
      ],
      [
        applicationId,
        unapprovedAssetId,
        experimentId,
        "low",
        "d".repeat(64),
        "pending_approval",
      ],
      [
        otherApplicationId,
        otherAssetId,
        otherExperimentId,
        "low",
        otherChecksum,
        "pending_approval",
      ],
      [
        thirdApplicationId,
        thirdAssetId,
        thirdExperimentId,
        "low",
        thirdChecksum,
        "pending_approval",
      ],
    ] as const) {
      await setup`INSERT INTO assets
        (application_id, id, experiment_id, status, channel, format, title,
         content, call_to_action, risk, content_sha256, author_id)
        VALUES (${appId}, ${assetKey}, ${expId}, ${status}, 'social', 'post',
                'Approved asset', 'Calm copy', 'Grow now', ${risk},
                ${contentHash}, 'author-1')`;
      const approvalIdsInserted = await setup<Array<{ id: string }>>`
        INSERT INTO approvals (application_id, id, asset_id)
        VALUES (${appId}, ${randomUUID()}, ${assetKey})
        RETURNING id::text AS id
      `;
      approvalIds.set(assetKey, approvalIdsInserted[0]!.id);
    }
    for (const [appId, id, marker] of [
      [applicationId, evidenceId, "spore"],
      [otherApplicationId, otherEvidenceId, "mycologist"],
      [thirdApplicationId, thirdEvidenceId, "moss"],
    ] as const) {
      await setup`INSERT INTO evidence_records
        (application_id, id, company_id, source, observed_at, content,
         content_sha256, confidence, sensitivity, trace_id,
         created_by_kind, created_by_id)
        VALUES (${appId}, ${id}, ${companyId}, 'fixture', now(), ${setup.json({
          marker,
        })}, ${canonicalSha256({ id })}, 1, 'internal', ${id}, 'human', 'fixture')`;
    }
    await setup.end({ timeout: 5 });
    sql = postgres(databaseUrl, {
      max: 4,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    store = new PostgresSocialExportStore(sql);
    reviewStore = new PostgresAssetReviewStore(sql);
    const approvalStore = new PostgresAssetApprovalStore(sql);
    for (const [appId, assetKey, contentHash, reviewerId, requestId] of [
      [
        applicationId,
        assetId,
        checksum,
        "reviewer-1",
        "5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a",
      ],
      [
        otherApplicationId,
        otherAssetId,
        otherChecksum,
        "reviewer-1",
        "5b5b5b5b-5b5b-4b5b-8b5b-5b5b5b5b5b5b",
      ],
      [
        thirdApplicationId,
        thirdAssetId,
        thirdChecksum,
        "reviewer-1",
        "5c5c5c5c-5c5c-4c5c-8c5c-5c5c5c5c5c5c",
      ],
    ] as const) {
      await reviewStore.record({
        applicationId: appId,
        assetId: assetKey,
        request: AssetReviewRequestSchema.parse({ requestId, locale: "en-US" }),
        reviewerId,
        policy: configuration.contentReviewPolicy,
        policyRevision,
        verdict: "passed",
        issues: [],
        requiredReviewers: 1,
        expectedContentSha256: contentHash,
      });
      const rows = await sql<Array<{ id: string }>>`
        SELECT id::text AS id FROM asset_revisions
         WHERE application_id = ${appId} AND asset_id = ${assetKey}
           AND content_sha256 = ${contentHash}
      `;
      const found = rows[0];
      if (!found) throw new Error("seeded review created no asset revision");
      revisionIds.set(assetKey, found.id);
    }
    // Resolve the reviewed assets' approvals through the production path so
    // the create gate can accept them; the unreviewed asset stays pending.
    for (const [appId, assetKey] of [
      [applicationId, assetId],
      [otherApplicationId, otherAssetId],
      [thirdApplicationId, thirdAssetId],
    ] as const) {
      const approvalId = approvalIds.get(assetKey);
      if (!approvalId) throw new Error(`no approval seeded for ${assetKey}`);
      await approvalStore.resolve(
        appId,
        approvalId,
        "approved",
        "reviewer-1",
        "Fixture approval",
      );
    }
    await sql`
      INSERT INTO asset_revisions
        (application_id, id, asset_id, revision, content_sha256, snapshot,
         author_id)
      VALUES
        (${applicationId}, '5d5d5d5d-5d5d-4d5d-8d5d-5d5d5d5d5d5d',
         ${unapprovedAssetId}, 1, ${"d".repeat(64)}, '{}', 'author-1')
    `;
    revisionIds.set(unapprovedAssetId, "5d5d5d5d-5d5d-4d5d-8d5d-5d5d5d5d5d5d");
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  function revisionIdFor(assetKey: string): string {
    const id = revisionIds.get(assetKey);
    if (!id) throw new Error(`no seeded revision for ${assetKey}`);
    return id;
  }

  function packageRequest(overrides: Record<string, unknown> = {}) {
    return SocialExportPackageRequestSchema.parse({
      requestId: randomUUID(),
      campaignId,
      campaignRevision: 1,
      deliverableId,
      deliverableRevision: 1,
      constraintPack: { key: "x_post", revision: 1 },
      accountRef: "spore-x-main",
      locale: "en-US",
      copy: "Spore makes the first grow calm.",
      thread: [],
      media: [
        {
          key: "cover",
          assetId,
          assetRevisionId: revisionIdFor(assetId),
          role: "primary",
          kind: "image",
          mimeType: "image/jpeg",
          checksumSha256: checksum,
          width: 1080,
          height: 1080,
          durationSeconds: null,
          altText: "Seedling on a windowsill",
        },
      ],
      destination: null,
      scheduledAt: null,
      checklist: [
        { key: "copy_within_limit", state: "completed", reason: null },
        { key: "thread_order_reviewed", state: "completed", reason: null },
      ],
      sourceEvidenceIds: [evidenceId],
      ...overrides,
    });
  }

  it("creates immutable revisions idempotently and rejects conflicting retries", async () => {
    const request = packageRequest();
    const first = await store.create(applicationId, request, "operator-1");
    expect(first).toMatchObject({
      applicationId,
      campaignId,
      deliverableId,
      revision: 1,
      accountRef: "spore-x-main",
    });
    expect(first.sha256).toMatch(/^[a-f0-9]{64}$/);

    const repeated = await store.create(applicationId, request, "operator-1");
    expect(repeated).toEqual(first);

    const edited = await store.create(
      applicationId,
      packageRequest({ copy: "Spore makes the FIRST grow calm." }),
      "operator-1",
    );
    expect(edited).toMatchObject({ revision: 2 });
    expect(edited.packageId).toBe(first.packageId);
    expect(edited.sha256).not.toBe(first.sha256);

    const earlier = await store.getRevision(applicationId, first.packageId, 1);
    expect(earlier).toEqual(first);

    await expect(
      store.create(
        applicationId,
        packageRequest({ requestId: request.requestId, copy: "changed" }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportConflictError);

    const revisions = await sql<Array<{ revision: number }>>`
      SELECT revision FROM social_export_package_revisions
       WHERE application_id = ${applicationId} AND package_id = ${first.packageId}
       ORDER BY revision
    `;
    expect(revisions.map((row) => row.revision)).toEqual([1, 2]);

    const externalActions = await sql<Array<{ id: string }>>`
      SELECT id FROM external_actions
       WHERE application_id = ${applicationId}
    `;
    expect(externalActions).toEqual([]);
  });

  it("persists nothing for validation, stale, and cross-application failures", async () => {
    const before = await sql<Array<{ revision: number }>>`
      SELECT revision FROM social_export_package_revisions
       WHERE application_id = ${applicationId}
    `;
    await expect(
      store.create(
        applicationId,
        // Two URLs exceed x_post@1's single-URL limit; the validator is the
        // only thing that can reject this, so nothing is persisted.
        packageRequest({
          copy: "https://spore.example/grow https://spore.example/shop",
        }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportValidationError);

    await expect(
      store.create(
        applicationId,
        packageRequest({ deliverableId: webDeliverableId }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportValidationError);

    await expect(
      store.create(
        applicationId,
        packageRequest({ deliverableRevision: 99 }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportValidationError);

    await expect(
      store.create(
        applicationId,
        packageRequest({ campaignId: otherCampaignId }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportNotFoundError);

    await expect(
      store.create(
        applicationId,
        packageRequest({ constraintPack: { key: "x_post", revision: 2 } }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialConstraintPackNotFoundError);

    await expect(
      store.create(
        applicationId,
        packageRequest({ sourceEvidenceIds: [otherEvidenceId] }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportValidationError);

    await expect(
      store.create(
        applicationId,
        packageRequest({
          media: [
            {
              key: "cover",
              assetId: otherAssetId,
              assetRevisionId: revisionIdFor(otherAssetId),
              role: "primary",
              kind: "image",
              mimeType: "image/jpeg",
              checksumSha256: otherChecksum,
              width: 1080,
              height: 1080,
              durationSeconds: null,
              altText: "Foreign asset",
            },
          ],
        }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportValidationError);

    await expect(
      store.create(
        applicationId,
        packageRequest({
          media: [
            {
              key: "cover",
              assetId: unapprovedAssetId,
              assetRevisionId: revisionIdFor(unapprovedAssetId),
              role: "primary",
              kind: "image",
              mimeType: "image/jpeg",
              checksumSha256: "d".repeat(64),
              width: 1080,
              height: 1080,
              durationSeconds: null,
              altText: "Not reviewed",
            },
          ],
        }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportValidationError);

    const after = await sql<Array<{ revision: number }>>`
      SELECT revision FROM social_export_package_revisions
       WHERE application_id = ${applicationId}
    `;
    expect(after).toEqual(before);
  });

  it("isolates spore, mycologist, and the generated third application", async () => {
    const sporePackages = await store.listByCampaign(applicationId, campaignId);
    expect(sporePackages.length).toBeGreaterThan(0);

    const other = await store.create(
      otherApplicationId,
      SocialExportPackageRequestSchema.parse({
        requestId: randomUUID(),
        campaignId: otherCampaignId,
        campaignRevision: 1,
        deliverableId: otherDeliverableId,
        deliverableRevision: 1,
        constraintPack: { key: "x_post", revision: 1 },
        accountRef: "mycologist-x-main",
        locale: "en-US",
        copy: "Mycologist grows quieter.",
        thread: [],
        media: [
          {
            key: "cover",
            assetId: otherAssetId,
            assetRevisionId: revisionIdFor(otherAssetId),
            role: "primary",
            kind: "image",
            mimeType: "image/jpeg",
            checksumSha256: otherChecksum,
            width: 1080,
            height: 1080,
            durationSeconds: null,
            altText: "Quiet grow",
          },
        ],
        destination: null,
        scheduledAt: null,
        checklist: [
          { key: "copy_within_limit", state: "completed", reason: null },
          { key: "thread_order_reviewed", state: "completed", reason: null },
        ],
        sourceEvidenceIds: [otherEvidenceId],
      }),
      "operator-1",
    );

    await expect(
      store.getRevision(applicationId, other.packageId, 1),
    ).rejects.toBeInstanceOf(SocialExportNotFoundError);
    expect(
      await store.listByCampaign(otherApplicationId, otherCampaignId),
    ).toHaveLength(1);
    expect(
      await store.listByCampaign(thirdApplicationId, thirdCampaignId),
    ).toEqual([]);

    const third = await store.create(
      thirdApplicationId,
      SocialExportPackageRequestSchema.parse({
        requestId: randomUUID(),
        campaignId: thirdCampaignId,
        campaignRevision: 1,
        deliverableId: thirdDeliverableId,
        deliverableRevision: 1,
        constraintPack: { key: "x_post", revision: 1 },
        accountRef: "moss-x-main",
        locale: "en-US",
        copy: "Moss stays calm.",
        thread: [],
        media: [
          {
            key: "cover",
            assetId: thirdAssetId,
            assetRevisionId: revisionIdFor(thirdAssetId),
            role: "primary",
            kind: "image",
            mimeType: "image/jpeg",
            checksumSha256: thirdChecksum,
            width: 1080,
            height: 1080,
            durationSeconds: null,
            altText: "Moss grow",
          },
        ],
        destination: null,
        scheduledAt: null,
        checklist: [
          { key: "copy_within_limit", state: "completed", reason: null },
          { key: "thread_order_reviewed", state: "completed", reason: null },
        ],
        sourceEvidenceIds: [thirdEvidenceId],
      }),
      "operator-1",
    );
    await expect(
      store.getRevision(applicationId, third.packageId, 1),
    ).rejects.toBeInstanceOf(SocialExportNotFoundError);
    expect(
      await store.listByCampaign(thirdApplicationId, thirdCampaignId),
    ).toHaveLength(1);
  });

  it("archives a manual publication with exact digest and immutable evidence", async () => {
    const created = await store.create(
      applicationId,
      packageRequest(),
      "operator-1",
    );
    const request = SocialManualPublicationRequestSchema.parse({
      requestId: randomUUID(),
      packageSha256: created.sha256,
      remoteUrl: "https://x.com/spore/status/4242",
      publishedAt: created.createdAt,
      remotePostId: "4242",
    });
    const publication = await store.archiveManualPublication(
      applicationId,
      created.packageId,
      created.revision,
      request,
      "operator-1",
    );
    expect(publication).toMatchObject({
      applicationId,
      packageId: created.packageId,
      revision: created.revision,
      packageSha256: created.sha256,
      remotePostId: "4242",
    });

    const repeated = await store.archiveManualPublication(
      applicationId,
      created.packageId,
      created.revision,
      request,
      "operator-1",
    );
    expect(repeated).toEqual(publication);

    const evidence = await sql<
      Array<{ id: string; source: string; content: unknown }>
    >`
      SELECT id::text AS id, source, content
        FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${publication.evidenceId}
    `;
    expect(evidence).toHaveLength(1);
    expect(evidence[0]!.source).toBe("social:manual_publication");
    expect(evidence[0]!.content).toMatchObject({
      kind: "social_manual_publication",
      packageId: created.packageId,
      revision: created.revision,
      packageSha256: created.sha256,
      campaignId,
      deliverableId,
      remoteUrl: "https://x.com/spore/status/4242",
      publishedAt: created.createdAt,
      remotePostId: "4242",
    });

    const archived = await store.getManualPublication(
      applicationId,
      created.packageId,
      created.revision,
    );
    expect(archived).toEqual(publication);
    expect(
      await store.getManualPublication(
        otherApplicationId,
        created.packageId,
        created.revision,
      ),
    ).toBeNull();

    await expect(
      store.archiveManualPublication(
        applicationId,
        created.packageId,
        created.revision,
        SocialManualPublicationRequestSchema.parse({
          requestId: randomUUID(),
          packageSha256: created.sha256,
          remoteUrl: "https://x.com/spore/status/9999",
          publishedAt: "2026-09-09T12:05:00.000Z",
        }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportConflictError);

    await expect(
      store.archiveManualPublication(
        applicationId,
        created.packageId,
        created.revision,
        SocialManualPublicationRequestSchema.parse({
          requestId: randomUUID(),
          packageSha256: "e".repeat(64),
          remoteUrl: "https://x.com/spore/status/9999",
          publishedAt: "2026-09-09T12:05:00.000Z",
        }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportConflictError);

    const externalActions = await sql<Array<{ id: string }>>`
      SELECT id FROM external_actions
       WHERE application_id = ${applicationId}
    `;
    expect(externalActions).toEqual([]);
  });

  it("rejects invalid remote URLs and unknown revisions without persisting", async () => {
    const created = await store.create(
      applicationId,
      packageRequest(),
      "operator-1",
    );
    const evidenceBefore = await sql<Array<{ id: string }>>`
      SELECT id FROM evidence_records
       WHERE application_id = ${applicationId}
         AND source = 'social:manual_publication'
    `;
    for (const remoteUrl of [
      "http://x.com/spore/status/1",
      "https://user:pass@x.com/spore/status/2",
      "https://x.com/spore/status/3#reply",
      "https://x.com/spore/status/4?token=abc123",
    ]) {
      await expect(
        store.archiveManualPublication(
          applicationId,
          created.packageId,
          created.revision,
          SocialManualPublicationRequestSchema.parse({
            requestId: randomUUID(),
            packageSha256: created.sha256,
            remoteUrl,
            publishedAt: "2026-09-09T12:00:00.000Z",
          }),
          "operator-1",
        ),
      ).rejects.toBeInstanceOf(SocialExportValidationError);
    }
    const evidenceAfter = await sql<Array<{ id: string }>>`
      SELECT id FROM evidence_records
       WHERE application_id = ${applicationId}
         AND source = 'social:manual_publication'
    `;
    expect(evidenceAfter).toEqual(evidenceBefore);

    await expect(
      store.archiveManualPublication(
        applicationId,
        "99999999-9999-4999-8999-999999999999",
        1,
        SocialManualPublicationRequestSchema.parse({
          requestId: randomUUID(),
          packageSha256: created.sha256,
          remoteUrl: "https://x.com/spore/status/5",
          publishedAt: created.createdAt,
        }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportNotFoundError);
  });

  it("rejects secret-shaped remote post IDs before any persistence", async () => {
    const created = await store.create(
      applicationId,
      packageRequest(),
      "operator-1",
    );
    await expect(
      store.archiveManualPublication(
        applicationId,
        created.packageId,
        created.revision,
        SocialManualPublicationRequestSchema.parse({
          requestId: randomUUID(),
          packageSha256: created.sha256,
          remoteUrl: "https://x.com/spore/status/secret",
          publishedAt: created.createdAt,
          remotePostId: "ghp_0123456789abcdefghijklmnopqrstuvwxyz",
        }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportValidationError);
    expect(
      await store.getManualPublication(
        applicationId,
        created.packageId,
        created.revision,
      ),
    ).toBeNull();
  });

  it("serializes concurrent archive attempts under the revision lock", async () => {
    const created = await store.create(
      applicationId,
      packageRequest(),
      "operator-1",
    );
    const evidenceBefore = await sql<Array<{ id: string }>>`
      SELECT id::text AS id FROM evidence_records
       WHERE application_id = ${applicationId}
         AND source = 'social:manual_publication'
    `;
    const attempts = await Promise.allSettled([
      store.archiveManualPublication(
        applicationId,
        created.packageId,
        created.revision,
        SocialManualPublicationRequestSchema.parse({
          requestId: randomUUID(),
          packageSha256: created.sha256,
          remoteUrl: "https://x.com/spore/status/4242",
          publishedAt: created.createdAt,
          remotePostId: "4242",
        }),
        "operator-1",
      ),
      store.archiveManualPublication(
        applicationId,
        created.packageId,
        created.revision,
        SocialManualPublicationRequestSchema.parse({
          requestId: randomUUID(),
          packageSha256: created.sha256,
          remoteUrl: "https://x.com/spore/status/4242",
          publishedAt: created.createdAt,
          remotePostId: "4242",
        }),
        "operator-1",
      ),
    ]);
    const fulfilled = attempts.filter(
      (outcome) => outcome.status === "fulfilled",
    );
    const rejected = attempts.filter(
      (outcome): outcome is PromiseRejectedResult =>
        outcome.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(SocialExportConflictError);
    const archivedRows = await sql<Array<{ id: string }>>`
      SELECT id::text AS id FROM social_manual_publications
       WHERE application_id = ${applicationId}
         AND package_id = ${created.packageId} AND revision = ${created.revision}
    `;
    expect(archivedRows).toHaveLength(1);
    const evidenceAfter = await sql<Array<{ id: string }>>`
      SELECT id::text AS id FROM evidence_records
       WHERE application_id = ${applicationId}
         AND source = 'social:manual_publication'
    `;
    expect(evidenceAfter.length - evidenceBefore.length).toBe(1);
  });

  it("keeps earlier revisions byte-identical after an edit", async () => {
    const first = await store.create(
      applicationId,
      packageRequest(),
      "operator-1",
    );
    const second = await store.create(
      applicationId,
      packageRequest({ copy: "Spore makes the calmest first grow." }),
      "operator-1",
    );
    const earlier = await store.getRevision(
      applicationId,
      first.packageId,
      first.revision,
    );
    expect(earlier).toEqual(first);
    expect(second.revision).toBeGreaterThan(first.revision);
    expect(second.sha256).not.toBe(first.sha256);
  });

  it("ties approvals to the exact reviewed content revision", async () => {
    const staleRevisionId = "5e5e5e5e-5e5e-4e5e-8e5e-5e5e5e5e5e5e";
    const staleChecksum = "e".repeat(64);
    // A second revision of the approved asset with different content that has
    // its own passing review: the resolved asset-level approval does not cover
    // this content, so the package must still be refused.
    await sql`
      INSERT INTO asset_revisions
        (application_id, id, asset_id, revision, content_sha256, snapshot,
         author_id)
      VALUES
        (${applicationId}, ${staleRevisionId}, ${assetId}, 2, ${staleChecksum},
         '{}', 'author-1')
    `;
    await sql`
      INSERT INTO asset_reviews (
        application_id, request_id, request_sha256, asset_id,
        asset_revision_id, policy_revision_sha256, locale, asset_risk,
        verdict, issues, review_kind, run_id, response_id, model,
        role_revision, critique, reviewer_id, previous_review_id
      ) VALUES (
        ${applicationId}, '5f5f5f5f-5f5f-4f5f-8f5f-5f5f5f5f5f5f',
        ${canonicalSha256("stale-review")}, ${assetId}, ${staleRevisionId},
        ${policyRevision}, 'en-US', 'low', 'passed', '[]',
        'deterministic', null, null, null, null, null, 'reviewer-2', null
      )
    `;
    await expect(
      store.create(
        applicationId,
        packageRequest({
          media: [
            {
              key: "cover",
              assetId,
              assetRevisionId: staleRevisionId,
              role: "primary",
              kind: "image",
              mimeType: "image/jpeg",
              checksumSha256: staleChecksum,
              width: 1080,
              height: 1080,
              durationSeconds: null,
              altText: "Stale content revision",
            },
          ],
        }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SocialExportValidationError);
  });

  it("does not let an approval resolved before a content change authorize it", async () => {
    const changedRevisionId = "6e6e6e6e-6e6e-4e6e-8e6e-6e6e6e6e6e6e";
    const changedChecksum = "f".repeat(64);
    await sql`
      INSERT INTO asset_revisions
        (application_id, id, asset_id, revision, content_sha256, snapshot,
         author_id)
      VALUES
        (${applicationId}, ${changedRevisionId}, ${assetId}, 3,
         ${changedChecksum}, '{}', 'author-1')
    `;
    await sql`
      INSERT INTO asset_reviews (
        application_id, request_id, request_sha256, asset_id,
        asset_revision_id, policy_revision_sha256, locale, asset_risk,
        verdict, issues, review_kind, run_id, response_id, model,
        role_revision, critique, reviewer_id, previous_review_id
      ) VALUES (
        ${applicationId}, '6f6f6f6f-6f6f-4f6f-8f6f-6f6f6f6f6f6f',
        ${canonicalSha256("changed-review")}, ${assetId}, ${changedRevisionId},
        ${policyRevision}, 'en-US', 'low', 'passed', '[]',
        'deterministic', null, null, null, null, null, 'reviewer-2', null
      )
    `;
    // Formalize the content change on the approved asset: the new revision
    // matches the asset's current digest and has a passing review, but the
    // existing approval was resolved before this revision existed.
    await sql`UPDATE assets SET content_sha256 = ${changedChecksum}
               WHERE application_id = ${applicationId} AND id = ${assetId}`;
    try {
      await expect(
        store.create(
          applicationId,
          packageRequest({
            media: [
              {
                key: "cover",
                assetId,
                assetRevisionId: changedRevisionId,
                role: "primary",
                kind: "image",
                mimeType: "image/jpeg",
                checksumSha256: changedChecksum,
                width: 1080,
                height: 1080,
                durationSeconds: null,
                altText: "Changed content revision",
              },
            ],
          }),
          "operator-1",
        ),
      ).rejects.toBeInstanceOf(SocialExportValidationError);
    } finally {
      await sql`UPDATE assets SET content_sha256 = ${checksum}
                 WHERE application_id = ${applicationId} AND id = ${assetId}`;
    }
  });

  it("normalizes line endings before the request and package digests", async () => {
    const requestId = randomUUID();
    const crlfRequest = packageRequest({
      requestId,
      copy: "Line one\r\nLine two",
      checklist: [
        { key: "copy_within_limit", state: "completed", reason: null },
        {
          key: "thread_order_reviewed",
          state: "completed",
          reason: "Because\r\nreasons",
        },
      ],
    });
    const lfRequest = packageRequest({
      requestId,
      copy: "Line one\nLine two",
      checklist: [
        { key: "copy_within_limit", state: "completed", reason: null },
        {
          key: "thread_order_reviewed",
          state: "completed",
          reason: "Because\nreasons",
        },
      ],
    });
    const crlfRevision = await store.create(
      applicationId,
      crlfRequest,
      "operator-1",
    );
    // Identical content with LF-only endings is the same logical request: it
    // must return the stored revision instead of raising a conflict, proving
    // the request digest sees the two payloads as equal.
    const lfRevision = await store.create(
      applicationId,
      lfRequest,
      "operator-1",
    );
    expect(lfRevision).toEqual(crlfRevision);
  });
}
