import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ExperimentSchema,
  GooglePlayPublicationEvidenceContentSchema,
  GooglePlayPublicationResultSchema,
  GooglePlayPublicationActionRequestSchema,
  StoreListingContentSchema,
  StoreListingProposalSchema,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
} from "@lantern/contracts";
import {
  diffStoreListingContent,
  storeListingContentSha256,
  storeListingRevisionSha256,
} from "@lantern/core";
import { canonicalSha256 } from "../src/canonical-json.js";
import { PostgresStoreConversionReadoutStore } from "../src/store-conversion-readout-store.js";
import { databaseUrlForTests } from "../../../test-support/database-url.js";

const databaseUrl = databaseUrlForTests();
const suite = databaseUrl ? describe : describe.skip;
suite("observed conversion readout production SQL", () => {
  const schema = `lantern_conversion_readout_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = randomUUID();
  const experimentId = randomUUID();
  const proposalId = randomUUID();
  const actionId = randomUUID();
  const approvalId = randomUUID();
  const evidenceId = randomUUID();
  const publicEvidenceId = randomUUID();
  const publicObservedAt = "2026-10-26T13:30:01.000Z";
  const baseSnapshotId = randomUUID();
  const snapshotId = randomUUID();
  const reportingConnectionId = randomUUID();
  const actor = {
    type: "system" as const,
    id: "growth-mission",
    requestId: randomUUID(),
  };
  const publishedAt = "2026-10-26T13:30:00.000Z";
  let currentTime = new Date("2026-10-29T00:00:00.000Z");
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    if (!databaseUrl)
      throw new Error("Disposable integration database required");
    sql = postgres(databaseUrl, {
      max: 1,
      prepare: false,
      onnotice: () => undefined,
    });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const directory = fileURLToPath(
        new URL("../migrations/", import.meta.url),
      );
      const migrations = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(join(directory, name), "utf8"));
      for (const migration of migrations) await sql.unsafe(migration);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros)
      VALUES(${applicationId},${companyId},${`readout-${applicationId.slice(0, 8)}`},'Readout fixture','active',1000000)`;
    // Local clocks fall back during the Oct 24 UTC export. A UTC day still lasts 24 hours.
    await sql`SET TIME ZONE 'Asia/Jerusalem'`;
    await seedPublicationAndExperiment();
  }, 120_000);

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  async function seedPublicationAndExperiment() {
    const baseContent = StoreListingContentSchema.parse({
      defaultLocale: "en-US",
      localizations: [
        {
          locale: "en-US",
          name: "Example",
          subtitle: null,
          shortDescription: "Old copy",
          fullDescription: null,
          promotionalText: null,
          keywords: [],
          releaseNotes: null,
        },
      ],
      screenshots: [],
      rating: null,
      reviews: [],
    });
    const targetContent = StoreListingContentSchema.parse({
      ...baseContent,
      localizations: [
        { ...baseContent.localizations[0]!, shortDescription: "Grow journal" },
      ],
    });
    const contentSha = storeListingContentSha256(targetContent);
    const baseRevision = storeListingRevisionSha256({
      platform: "google_play",
      externalAppId: "com.example.readout",
      sourceRevision: "base",
      content: baseContent,
    });
    const baseRequestId = randomUUID();
    await sql`INSERT INTO store_listing_snapshots(application_id,id,platform,external_app_id,version,source_revision,revision_sha256,content,collected_at,request_sha256,request_id,created_by)
      VALUES(${applicationId},${baseSnapshotId},'google_play','com.example.readout',1,'base',${baseRevision},${sql.json(baseContent)},${publishedAt}::timestamptz,${"a".repeat(64)},${baseRequestId},'fixture')`;
    const proposal = StoreListingProposalSchema.parse({
      id: proposalId,
      applicationId,
      platform: "google_play",
      externalAppId: "com.example.readout",
      baseSnapshotId,
      baseRevisionSha256: baseRevision,
      targetContent,
      targetContentSha256: contentSha,
      diff: diffStoreListingContent(baseContent, targetContent),
      evidenceIds: [evidenceId],
      opportunityIds: [],
      status: "current",
      createdBy: "operator",
      createdAt: publishedAt,
    });
    const request = GooglePlayPublicationActionRequestSchema.parse({
      connectionId: randomUUID(),
      packageName: proposal.externalAppId,
      proposal,
      previewDiff: proposal.diff,
    });
    const requestSha = canonicalSha256(request);
    const publication = GooglePlayPublicationResultSchema.parse({
      provider: googlePlayMcpProvider,
      observedAt: publishedAt,
      kind: "metadata_publication",
      proposalId,
      proposalContentSha256: contentSha,
      packageName: proposal.externalAppId,
      editId: "edit-readout",
      committed: true,
      operations: [
        {
          locale: "en-US",
          operation: "updated",
          changedFields: ["shortDescription"],
        },
      ],
      resultingListings: [
        {
          language: "en-US",
          title: "Example",
          shortDescription: "Grow journal",
          fullDescription: null,
          video: null,
        },
      ],
    });
    const evidenceContent = GooglePlayPublicationEvidenceContentSchema.parse({
      ...publication,
      schemaVersion: "1.0.0",
      epistemicStatus: "source_claim",
      captureMethod: "google_play_mcp",
      untrusted: true,
    });
    const provenance = [
      {
        kind: "tool",
        source: googlePlayMcpProvider,
        observedAt: publishedAt,
        contentSha256: canonicalSha256(publication),
        revision: googlePlayMcpAdapterRevision,
      },
    ];
    const snapshotRevision = `${googlePlayMcpAdapterRevision}:${requestSha}`;
    const resultingRevision = storeListingRevisionSha256({
      platform: "google_play",
      externalAppId: proposal.externalAppId,
      sourceRevision: snapshotRevision,
      content: targetContent,
    });
    await sql`INSERT INTO external_actions(application_id,id,action_type,idempotency_key,request_sha256,approved_request_sha256,request,status,response,created_at,completed_at,company_id,trace_id,causation_id,correlation_id,provenance,created_by_kind,created_by_id)
      VALUES(${applicationId},${actionId},'store_listing.publish.google_play','readout-publication',${requestSha},${requestSha},${sql.json(request)},'succeeded',${sql.json({ publication, evidenceId, snapshotId, resultingRevisionSha256: resultingRevision })},${publishedAt}::timestamptz,${publishedAt}::timestamptz,${companyId},${actionId},${proposalId},${proposalId},'[]','service','fixture')`;
    await sql`INSERT INTO external_action_approvals(application_id,id,external_action_id,request_sha256,status,resolved_at,resolved_by)
      VALUES(${applicationId},${approvalId},${actionId},${requestSha},'approved',${publishedAt}::timestamptz,'operator')`;
    await sql`UPDATE external_actions SET approval_id=${approvalId} WHERE application_id=${applicationId} AND id=${actionId}`;
    await sql`INSERT INTO evidence_records(application_id,id,company_id,source,observed_at,content,content_sha256,confidence,sensitivity,provenance,trace_id,causation_id,correlation_id,created_by_kind,created_by_id)
      VALUES(${applicationId},${evidenceId},${companyId},'aso:google_play:metadata_publication',${publishedAt}::timestamptz,${sql.json(evidenceContent)},${canonicalSha256(evidenceContent)},1,'internal',${sql.json(provenance)},${actionId},${actionId},${proposalId},'service','google-play-publication')`;
    await sql`INSERT INTO store_listing_snapshots(application_id,id,platform,external_app_id,version,source_revision,revision_sha256,content,collected_at,request_sha256,request_id,created_by)
      VALUES(${applicationId},${snapshotId},'google_play','com.example.readout',2,${snapshotRevision},${resultingRevision},${sql.json(targetContent)},${publishedAt}::timestamptz,${requestSha},'readout-publication','google-play-publication')`;
    await sql`INSERT INTO store_listing_snapshot_evidence(application_id,snapshot_id,evidence_id) VALUES(${applicationId},${snapshotId},${evidenceId})`;
    const publicContent = {
      kind: "public_google_play_snapshot",
      epistemicStatus: "source_claim",
      untrusted: true,
      packageName: "com.example.readout",
      country: "us",
      language: "en",
      url: "https://play.google.com/store/apps/details?id=com.example.readout&hl=en&gl=us",
      title: "Example",
      summary: "Grow journal",
      description: "Public description",
    };
    const publicDigest = canonicalSha256(publicContent);
    await sql`INSERT INTO evidence_records(application_id,id,company_id,source,observed_at,content,content_sha256,confidence,sensitivity,provenance,trace_id,created_by_kind,created_by_id)
      VALUES(${applicationId},${publicEvidenceId},${companyId},'google-play-public:com.example.readout:us:en',${publicObservedAt}::timestamptz,${sql.json(publicContent)},${publicDigest},1,'internal',${sql.json([{ kind: "tool", source: "google-play-public", observedAt: publicObservedAt, contentSha256: publicDigest }])},${actionId},'service','public-play-collector')`;

    const plan = {
      revision: 1,
      method: "observed_store_conversion_pre_post",
      applicationId,
      experimentId,
      experimentSha256: "b".repeat(64),
      planSha256: "c".repeat(64),
      provider: "google-play-cloud-storage",
      normalizationRevision: "google-play-cloud-storage-v4",
      rawArtifactId: randomUUID(),
      baseline: {
        ratioObservationId: randomUUID(),
        ratioSeriesId: randomUUID(),
        visitorsObservationId: randomUUID(),
        visitorsSeriesId: randomUUID(),
        acquisitionsObservationId: randomUUID(),
        acquisitionsSeriesId: randomUUID(),
        visitors: "100",
        acquisitions: "20",
        ratio: 0.2,
        windowStart: "2026-10-20T00:00:00Z",
        windowEnd: "2026-10-21T00:00:00Z",
        freshUntil: "2026-10-28T00:00:00Z",
      },
      target: 0.2,
      minimumVisitors: 50,
      durationDays: 2,
      guardrails: [],
      windowStartsAfter: "separately_approved_verified_publication",
      coverage:
        "Observed exported country buckets only, including privacy-grouped Other. Omitted populations remain unknown; pre/post differences do not establish causal lift.",
      preparedAt: "2026-10-25T00:00:00Z",
      binding: {
        requestId: randomUUID(),
        boundAt: "2026-10-26T12:00:00Z",
        boundBy: "operator",
        publicationTarget: {
          proposalId,
          targetContentSha256: contentSha,
          baseSnapshotId,
          externalAppId: "com.example.readout",
          reportingGraceDays: 7,
        },
      },
    };
    const experiment = ExperimentSchema.parse({
      id: experimentId,
      applicationId,
      hypothesisId: randomUUID(),
      title: "Readout fixture",
      status: "draft",
      audience: "store visitors",
      channel: "google_play",
      message: "Grow journal",
      mechanism: "observational",
      assetIds: [],
      primaryMetric: "store_listing_conversion_rate",
      storeConversionPlan: plan,
      guardrails: [],
      baseline: 0.2,
      target: 0.2,
      minimumSample: 50,
      timeboxDays: 2,
      budgetLimitMicros: "0",
      autonomyLevel: "L1",
      result: null,
      confidence: null,
      decision: "pending",
      learning: null,
      createdAt: "2026-10-25T00:00:00Z",
      updatedAt: "2026-10-25T00:00:00Z",
    });
    await sql`INSERT INTO hypotheses(application_id,id,specification,created_at)
      VALUES(${applicationId},${experiment.hypothesisId},'{}','2026-10-25T00:00:00Z')`;
    await sql`INSERT INTO experiments(application_id,id,hypothesis_id,title,specification,status,created_at,updated_at)
      VALUES(${applicationId},${experimentId},${experiment.hypothesisId},${experiment.title},${sql.json(experiment)},'draft',${experiment.createdAt},${experiment.updatedAt})`;
  }

  async function makeBoundExperimentCopy() {
    const [row] = await sql<Array<{ specification: unknown }>>`
      SELECT specification FROM experiments
      WHERE application_id=${applicationId} AND id=${experimentId}
    `;
    const original = ExperimentSchema.parse(row!.specification);
    const id = randomUUID();
    const hypothesisId = randomUUID();
    const copy = ExperimentSchema.parse({
      ...original,
      id,
      hypothesisId,
      storeConversionReadout: undefined,
    });
    await sql`INSERT INTO hypotheses(application_id,id,specification,created_at)
      VALUES(${applicationId},${hypothesisId},'{}',${copy.createdAt})`;
    await sql`INSERT INTO experiments(application_id,id,hypothesis_id,title,specification,status,created_at,updated_at)
      VALUES(${applicationId},${id},${hypothesisId},${copy.title},${sql.json(copy)},'draft',${copy.createdAt},${copy.updatedAt})`;
    return id;
  }

  async function insertDailyExport(
    day: string,
    metrics: readonly (readonly [string, string, string])[],
    normalizedAt = `${day}T23:59:59Z`,
    stream = "store_reports",
  ) {
    const artifactId = randomUUID();
    const windowStart = `${day}T00:00:00Z`;
    const artifactContent = JSON.stringify({
      normalization: {
        revision: "google-play-cloud-storage-v4",
        derivedDays: [day],
      },
    });
    const artifactHash = createHash("sha256")
      .update(artifactContent)
      .digest("hex");
    const windowEnd = new Date(
      Date.parse(windowStart) + 24 * 60 * 60 * 1000,
    ).toISOString();
    await sql`INSERT INTO raw_artifacts(application_id,id,company_id,provider,stream,source_id,media_type,encoding,content,content_sha256,byte_size,collected_at,sensitivity,trace_id,created_by_kind,created_by_id)
      VALUES(${applicationId},${artifactId},${companyId},'google-play-cloud-storage',${stream},${artifactId},'application/json','utf8',${artifactContent},${artifactHash},${Buffer.byteLength(artifactContent)},${normalizedAt},'internal',${artifactId},'service','fixture')`;
    for (const [metric, unit, value] of metrics) {
      const seriesId = randomUUID();
      const observationId = randomUUID();
      await sql`INSERT INTO metric_series(application_id,id,company_id,provider,stream,metric,unit,dimensions,definition_sha256,trace_id,created_by_kind,created_by_id)
        VALUES(${applicationId},${seriesId},${companyId},'google-play-cloud-storage',${stream},${metric},${unit},'{"store":"google_play"}',${canonicalSha256({ metric, day, artifactId })},${seriesId},'service','fixture')`;
      await sql`INSERT INTO metric_observations(application_id,id,company_id,series_id,window_start,window_end,value,identity_coverage,attribution_confidence,raw_artifact_id,normalization_revision,normalized_at,fresh_until,trace_id,created_by_kind,created_by_id)
        VALUES(${applicationId},${observationId},${companyId},${seriesId},${windowStart},${windowEnd},${value},0,0,${artifactId},'google-play-cloud-storage-v4',${normalizedAt},${normalizedAt},${observationId},'service','fixture')`;
    }
    return artifactId;
  }

  async function prepareDiscoveryFeed(
    derivedDays: readonly string[],
    options: {
      status?: string;
      lastAttemptAt?: string;
      lastSuccessAt?: string | null;
      errorCode?: string | null;
      contentHash?: string;
      content?: string;
    } = {},
  ) {
    const accountIdentity =
      "buckets/pubsite_prod_123/applications/com.example.readout";
    const stream = `store.discovery.${reportingConnectionId}`;
    await sql`DELETE FROM raw_artifacts WHERE application_id=${applicationId} AND stream=${stream}`;
    await sql`DELETE FROM collection_cursors WHERE application_id=${applicationId} AND provider='google-play-cloud-storage' AND stream=${stream}`;
    await sql`INSERT INTO integration_connections(
      id,company_id,application_id,scope,provider,display_name,capabilities,
      granted_scopes,account_identity,manifest_revision,enabled,created_by
    ) VALUES(
      ${reportingConnectionId},${companyId},${applicationId},'application',
      'google-play-cloud-storage','Reporting fixture','["measurement.collect.store_reports"]'::jsonb,'[]'::jsonb,
      ${accountIdentity},'fixture/v1',true,'integration-test'
    ) ON CONFLICT (id) DO NOTHING`;
    const lastAttemptAt = options.lastAttemptAt ?? currentTime.toISOString();
    const cursorValue = {
      connectionId: reportingConnectionId,
      accountIdentity,
      reportKind: "discovery",
      windowStart: "2026-10-01",
      windowEnd: "2026-10-29",
      watermarkExclusive: "2026-10-29T00:00:00.000Z",
      overlapDays: 5,
      reportingLagDays: 3,
      rowCount: 1,
      noData: derivedDays.length === 0,
      privacyCaveat: "fixture",
      coverageCaveat: "fixture",
    };
    await sql`INSERT INTO collection_cursors(
      application_id,id,company_id,provider,stream,cursor,cursor_sha256,
      last_attempt_at,last_success_at,fresh_until,status,error_code,error_message,
      provenance,trace_id,created_by_kind,created_by_id,version
    ) VALUES(
      ${applicationId},${randomUUID()},${companyId},'google-play-cloud-storage',
      ${stream},${sql.json(cursorValue)},${canonicalSha256(cursorValue)},
      ${lastAttemptAt},${options.lastSuccessAt === undefined ? lastAttemptAt : options.lastSuccessAt},
      ${options.status === "failed" ? null : new Date(Date.parse(lastAttemptAt) + 72 * 60 * 60 * 1000).toISOString()},
      ${options.status ?? "healthy"},${options.errorCode ?? null},
      ${options.errorCode ? "fixture failure" : null},'[]'::jsonb,${randomUUID()},
      'service','integration-test',1
    )`;
    const content =
      options.content ??
      JSON.stringify({
        normalization: {
          revision: "google-play-cloud-storage-v4",
          derivedDays,
        },
      });
    const contentHash =
      options.contentHash ?? createHash("sha256").update(content).digest("hex");
    const artifactId = randomUUID();
    await sql`INSERT INTO raw_artifacts(
      application_id,id,company_id,provider,stream,source_id,media_type,
      encoding,content,content_sha256,byte_size,collected_at,sensitivity,
      trace_id,created_by_kind,created_by_id
    ) VALUES(
      ${applicationId},${artifactId},${companyId},'google-play-cloud-storage',
      ${stream},${artifactId},'application/json','utf8',${content},${contentHash},
      ${Buffer.byteLength(content)},${lastAttemptAt},'internal',${randomUUID()},
      'service','integration-test'
    )`;
    return { artifactId, stream, accountIdentity };
  }

  async function clearFixtureExports() {
    await sql`DELETE FROM metric_observations
      WHERE application_id=${applicationId}
        AND series_id IN (
          SELECT id FROM metric_series
          WHERE application_id=${applicationId}
            AND provider='google-play-cloud-storage'
            AND stream IN ('store_reports',${`store.discovery.${reportingConnectionId}`})
        )`;
    await sql`DELETE FROM metric_series
      WHERE application_id=${applicationId}
        AND provider='google-play-cloud-storage'
        AND stream IN ('store_reports',${`store.discovery.${reportingConnectionId}`})`;
    await sql`DELETE FROM raw_artifacts
      WHERE application_id=${applicationId}
        AND stream IN ('store_reports',${`store.discovery.${reportingConnectionId}`})`;
    await sql`DELETE FROM collection_cursors
      WHERE application_id=${applicationId}
        AND provider='google-play-cloud-storage'
        AND stream=${`store.discovery.${reportingConnectionId}`}`;
  }

  async function insertOtherPublication(
    status: string,
    createdAt = "2026-10-28T12:00:00Z",
  ) {
    const id = randomUUID();
    const executionLeaseId = status === "executing" ? randomUUID() : null;
    await sql`INSERT INTO external_actions(application_id,id,action_type,idempotency_key,request_sha256,status,request,created_at,completed_at,next_attempt_at,execution_lease_id,execution_lease_expires_at,company_id,trace_id,causation_id,correlation_id,provenance,created_by_kind,created_by_id)
      VALUES(${applicationId},${id},'store_listing.publish.google_play',${`other-${id}`},${"d".repeat(64)},${status},${sql.json({ packageName: "com.example.readout" })},${createdAt},${status === "succeeded" ? "2026-10-28T12:01:00Z" : null},${createdAt},${executionLeaseId},${executionLeaseId ? "2026-10-28T13:00:00Z" : null},${companyId},${id},${id},${id},'[]','service','fixture')`;
    return id;
  }

  async function insertLaterListingSnapshot(
    rawContent: unknown,
    sourceRevision: string,
    collectedAt = "2026-10-27T12:00:00Z",
  ) {
    const content = StoreListingContentSchema.parse(rawContent);
    const [versionRow] = await sql<Array<{ version: number }>>`
      SELECT COALESCE(MAX(version), 0) + 1 AS version
      FROM store_listing_snapshots
      WHERE application_id = ${applicationId}
        AND platform = 'google_play' AND external_app_id = 'com.example.readout'
    `;
    if (!versionRow) throw new Error("Could not allocate snapshot version");
    const id = randomUUID();
    const revisionSha256 = storeListingRevisionSha256({
      platform: "google_play",
      externalAppId: "com.example.readout",
      sourceRevision,
      content,
    });
    await sql`INSERT INTO store_listing_snapshots(
      application_id,id,platform,external_app_id,version,source_revision,
      revision_sha256,content,collected_at,request_sha256,request_id,created_by
    ) VALUES(
      ${applicationId},${id},'google_play','com.example.readout',
      ${versionRow.version},${sourceRevision},${revisionSha256},${sql.json(content)},
      ${collectedAt},${"9".repeat(64)},${randomUUID()},'fixture'
    )`;
    return { id, revisionSha256 };
  }

  it("leaves an unbound JSON-null plan untouched during an application tick", async () => {
    const [row] = await sql<Array<{ specification: unknown }>>`
      SELECT specification FROM experiments WHERE application_id=${applicationId} AND id=${experimentId}
    `;
    const original = ExperimentSchema.parse(row?.specification);
    const unbound = ExperimentSchema.parse({
      ...original,
      storeConversionPlan: { ...original.storeConversionPlan, binding: null },
    });
    const before = await sql`
      SELECT sequence FROM experiment_events WHERE application_id=${applicationId}
    `;
    await sql`UPDATE experiments SET specification=${sql.json(unbound)}
      WHERE application_id=${applicationId} AND id=${experimentId}`;
    try {
      const store = new PostgresStoreConversionReadoutStore(
        sql,
        () => currentTime,
      );
      expect(await store.advanceForApplication(applicationId, actor)).toEqual(
        [],
      );
      const [after] = await sql<Array<{ specification: unknown }>>`
        SELECT specification FROM experiments WHERE application_id=${applicationId} AND id=${experimentId}
      `;
      expect(after?.specification).toEqual(unbound);
      expect(
        await sql`SELECT sequence FROM experiment_events WHERE application_id=${applicationId}`,
      ).toEqual(before);
    } finally {
      await sql`UPDATE experiments SET specification=${sql.json(original)}
        WHERE application_id=${applicationId} AND id=${experimentId}`;
    }
  });

  it.each([
    ["unapproved publication", "unapproved"],
    ["approval request hash mismatch", "approval-hash"],
    ["action request hash mismatch", "action-hash"],
    ["response target digest mismatch", "target-digest"],
    ["no-op publication", "no-op"],
    ["publication requiring reconciliation", "reconciling"],
    ["missing successful proof", "missing"],
    ["missing same-app evidence reference", "missing-evidence"],
    ["missing same-app snapshot reference", "missing-snapshot"],
  ])(
    "refuses %s without opening a window or changing lifecycle",
    async (_label, fault) => {
      const copyId = await makeBoundExperimentCopy();
      const [oldAction] = await sql<
        Array<{ status: string; request_sha256: string; response: unknown }>
      >`
      SELECT status,request_sha256,response FROM external_actions
      WHERE application_id=${applicationId} AND id=${actionId}
    `;
      const [oldApproval] = await sql<
        Array<{ status: string; request_sha256: string }>
      >`
      SELECT status,request_sha256 FROM external_action_approvals
      WHERE application_id=${applicationId} AND id=${approvalId}
    `;
      try {
        if (fault === "unapproved")
          await sql`UPDATE external_action_approvals SET status='rejected' WHERE application_id=${applicationId} AND id=${approvalId}`;
        else if (fault === "approval-hash")
          await sql`UPDATE external_action_approvals SET request_sha256=${"f".repeat(64)} WHERE application_id=${applicationId} AND id=${approvalId}`;
        else if (fault === "action-hash")
          await sql`UPDATE external_actions SET request_sha256=${"f".repeat(64)},approved_request_sha256=${"f".repeat(64)} WHERE application_id=${applicationId} AND id=${actionId}`;
        else if (fault === "target-digest")
          await sql`UPDATE external_actions SET response=jsonb_set(response,'{publication,proposalContentSha256}',to_jsonb(${"e".repeat(64)}::text)) WHERE application_id=${applicationId} AND id=${actionId}`;
        else if (fault === "no-op")
          await sql`UPDATE external_actions SET response=jsonb_set(response,'{publication,committed}','false'::jsonb) WHERE application_id=${applicationId} AND id=${actionId}`;
        else if (fault === "reconciling")
          await sql`UPDATE external_actions SET status='reconciling' WHERE application_id=${applicationId} AND id=${actionId}`;
        else if (fault === "missing")
          await sql`UPDATE external_actions SET status='failed' WHERE application_id=${applicationId} AND id=${actionId}`;
        else if (fault === "missing-evidence")
          await sql`UPDATE external_actions SET response=jsonb_set(response,'{evidenceId}',to_jsonb(${randomUUID()}::text)) WHERE application_id=${applicationId} AND id=${actionId}`;
        else if (fault === "missing-snapshot")
          await sql`UPDATE external_actions SET response=jsonb_set(response,'{snapshotId}',to_jsonb(${randomUUID()}::text)) WHERE application_id=${applicationId} AND id=${actionId}`;

        const result = await new PostgresStoreConversionReadoutStore(
          sql,
          () => currentTime,
        ).advance(applicationId, copyId, actor);
        expect(result.storeConversionReadout).toMatchObject({
          status: expect.stringMatching(/^(waiting_publication|blocked)$/),
          publication: null,
          window: null,
          outcome: null,
        });
        expect(result.status).toBe("draft");
        expect(result.decision).toBe("pending");
        const [stored] = await sql<Array<{ specification: unknown }>>`
        SELECT specification FROM experiments WHERE application_id=${applicationId} AND id=${copyId}
      `;
        const persisted = ExperimentSchema.parse(stored!.specification);
        expect(persisted.status).toBe("draft");
        expect(persisted.storeConversionReadout?.outcome).toBeNull();
      } finally {
        await sql`UPDATE external_actions SET application_id=${applicationId},status=${oldAction!.status},
        request_sha256=${oldAction!.request_sha256},approved_request_sha256=${oldAction!.request_sha256},
        approval_id=${approvalId},response=${sql.json(oldAction!.response as Parameters<typeof sql.json>[0])} WHERE id=${actionId}`;
        await sql`UPDATE external_action_approvals SET application_id=${applicationId},status=${oldApproval!.status},
        request_sha256=${oldApproval!.request_sha256} WHERE id=${approvalId}`;
      }
    },
  );

  it.each([
    "missing",
    "old",
    "future",
    "package",
    "locale",
    "copy",
    "digest",
    "restricted",
    "expired",
    "creator",
    "provenance",
  ])(
    "requires independent public exposure: refuses %s proof despite valid private commit/readback",
    async (fault) => {
      const copyId = await makeBoundExperimentCopy();
      const [original] = await sql<
        Array<{
          source: string;
          observed_at: Date;
          content: Record<string, unknown>;
          content_sha256: string;
          sensitivity: string;
          expires_at: Date | null;
          created_by_id: string;
          provenance: unknown;
        }>
      >`
        SELECT source,observed_at,content,content_sha256,sensitivity,expires_at,created_by_id,provenance FROM evidence_records WHERE application_id=${applicationId} AND id=${publicEvidenceId}`;
      if (!original) throw new Error("Missing valid public fixture");
      const content = {
        ...original.content,
        ...(fault === "package" ? { packageName: "com.example.other" } : {}),
        ...(fault === "locale" ? { language: "fr" } : {}),
        ...(fault === "copy" ? { summary: "Old copy" } : {}),
      };
      const digest =
        fault === "digest" ? "0".repeat(64) : canonicalSha256(content);
      const observedAt =
        fault === "old"
          ? "2026-10-26T13:29:00.000Z"
          : fault === "future"
            ? "2030-01-01T00:00:00.000Z"
            : publicObservedAt;
      try {
        await sql`UPDATE evidence_records SET source=${fault === "missing" ? "unrelated" : original.source},observed_at=${observedAt}::timestamptz,
          content=${sql.json(content as never)},content_sha256=${digest},sensitivity=${fault === "restricted" ? "restricted" : "internal"},
          expires_at=${fault === "expired" ? "2026-10-28T00:00:00Z" : null}::timestamptz,
          created_by_id=${fault === "creator" ? "untrusted-agent" : "public-play-collector"},
          provenance=${sql.json(fault === "provenance" ? [] : [{ kind: "tool", source: "google-play-public", observedAt, contentSha256: digest }])}
          WHERE application_id=${applicationId} AND id=${publicEvidenceId}`;
        const result = await new PostgresStoreConversionReadoutStore(
          sql,
          () => currentTime,
        ).advance(applicationId, copyId, actor);
        expect(result.storeConversionReadout).toMatchObject({
          status: "waiting_publication",
          publication: null,
          window: null,
          aggregate: null,
          outcome: null,
        });
        expect(result.status).toBe("draft");
      } finally {
        await sql`UPDATE evidence_records SET source=${original.source},observed_at=${original.observed_at},content=${sql.json(original.content as never)},
          content_sha256=${original.content_sha256},sensitivity=${original.sensitivity},expires_at=${original.expires_at},created_by_id=${original.created_by_id},provenance=${sql.json(original.provenance as never)}
          WHERE application_id=${applicationId} AND id=${publicEvidenceId}`;
      }
    },
  );

  it("anchors the window to public observation rather than private commit time", async () => {
    const copyId = await makeBoundExperimentCopy();
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout?.publication).toMatchObject({
      evidenceId,
      publicEvidenceId,
      publishedAt: publicObservedAt,
      externalActionId: actionId,
      snapshotId,
    });
  });

  it("starts after the public observation's UTC day and keeps that anchor on refresh", async () => {
    const copyId = await makeBoundExperimentCopy();
    const [source] = await sql<
      Array<{
        content: Record<string, unknown>;
        content_sha256: string;
        provenance: unknown;
      }>
    >`
      SELECT content,content_sha256,provenance FROM evidence_records WHERE application_id=${applicationId} AND id=${publicEvidenceId}`;
    if (!source) throw new Error("Missing public fixture");
    const laterId = randomUUID();
    const firstPublicAt = "2026-10-27T01:00:00.000Z";
    try {
      await sql`UPDATE evidence_records SET observed_at=${firstPublicAt}::timestamptz,
        provenance=${sql.json([{ kind: "tool", source: "google-play-public", observedAt: firstPublicAt, contentSha256: source.content_sha256 }])}
        WHERE application_id=${applicationId} AND id=${publicEvidenceId}`;
      const store = new PostgresStoreConversionReadoutStore(
        sql,
        () => currentTime,
      );
      const first = await store.advance(applicationId, copyId, actor);
      expect(first.storeConversionReadout?.window).toMatchObject({
        startDay: "2026-10-28",
        endDay: "2026-10-30",
      });
      const nextAt = "2026-10-28T10:00:00.000Z";
      await sql`INSERT INTO evidence_records(application_id,id,company_id,source,observed_at,content,content_sha256,confidence,sensitivity,provenance,trace_id,created_by_kind,created_by_id)
        VALUES(${applicationId},${laterId},${companyId},'google-play-public:com.example.readout:us:en',${nextAt}::timestamptz,${sql.json(source.content as never)},${source.content_sha256},1,'internal',${sql.json([{ kind: "tool", source: "google-play-public", observedAt: nextAt, contentSha256: source.content_sha256 }])},${actionId},'service','public-play-collector')`;
      const next = await store.advance(applicationId, copyId, actor);
      expect(next.storeConversionReadout?.publication).toEqual(
        first.storeConversionReadout?.publication,
      );
      expect(next.storeConversionReadout?.window).toEqual(
        first.storeConversionReadout?.window,
      );
    } finally {
      await sql`DELETE FROM evidence_records WHERE application_id=${applicationId} AND id=${laterId}`;
      await sql`UPDATE evidence_records SET observed_at=${publicObservedAt}::timestamptz,provenance=${sql.json(source.provenance as never)} WHERE application_id=${applicationId} AND id=${publicEvidenceId}`;
    }
  });

  it("does not keep a completed private-only legacy receipt as proof of public exposure", async () => {
    const copyId = await makeBoundExperimentCopy();
    const store = new PostgresStoreConversionReadoutStore(
      sql,
      () => new Date("2026-11-10T00:00:00Z"),
    );
    const completed = await store.advance(applicationId, copyId, actor);
    expect(completed.storeConversionReadout?.status).toBe("completed");
    const legacy = ExperimentSchema.parse({
      ...completed,
      storeConversionReadout: {
        ...completed.storeConversionReadout,
        publication: {
          ...completed.storeConversionReadout?.publication,
          evidenceId,
          publicEvidenceId: undefined,
          publishedAt,
        },
      },
    });
    await sql`UPDATE experiments SET specification=${sql.json(legacy)} WHERE application_id=${applicationId} AND id=${copyId}`;
    await sql`UPDATE evidence_records SET source='temporarily-unavailable-public-fixture' WHERE application_id=${applicationId} AND id=${publicEvidenceId}`;
    try {
      const corrected = await store.advance(applicationId, copyId, actor);
      expect(corrected.storeConversionReadout).toMatchObject({
        status: "waiting_publication",
        publication: null,
        window: null,
        outcome: null,
      });
      expect(corrected.decision).toBe("pending");
    } finally {
      await sql`UPDATE evidence_records SET source='google-play-public:com.example.readout:us:en' WHERE application_id=${applicationId} AND id=${publicEvidenceId}`;
    }
  });

  it("counts an observed zero-visitor day without inventing a ratio and freezes its terminal receipt", async () => {
    const firstDayArtifact = randomUUID();
    const secondDayArtifact = randomUUID();
    const ids: string[] = [];
    for (const [day, artifactId, metrics] of [
      [
        "2026-10-27",
        firstDayArtifact,
        [
          ["store_listing_visitors", "count", "0"],
          ["store_listing_acquisitions", "count", "0"],
        ],
      ],
      [
        "2026-10-28",
        secondDayArtifact,
        [
          ["store_listing_visitors", "count", "100"],
          ["store_listing_acquisitions", "count", "20"],
          ["store_listing_conversion_rate", "ratio", "0.2"],
        ],
      ],
    ] as const) {
      await sql`INSERT INTO raw_artifacts(application_id,id,company_id,provider,stream,source_id,media_type,encoding,content,content_sha256,byte_size,collected_at,sensitivity,trace_id,created_by_kind,created_by_id)
        VALUES(${applicationId},${artifactId},${companyId},'google-play-cloud-storage','store_reports',${artifactId},'application/json','utf8','{}',${"d".repeat(64)},2,${`${day}T23:59:00Z`},'internal',${artifactId},'service','fixture')`;
      for (const [metric, unit, value] of metrics) {
        const seriesId = randomUUID();
        const observationId = randomUUID();
        ids.push(observationId);
        await sql`INSERT INTO metric_series(application_id,id,company_id,provider,stream,metric,unit,dimensions,definition_sha256,trace_id,created_by_kind,created_by_id)
          VALUES(${applicationId},${seriesId},${companyId},'google-play-cloud-storage','store_reports',${metric},${unit},'{"store":"google_play"}',${canonicalSha256({ metric, day })},${seriesId},'service','fixture')`;
        await sql`INSERT INTO metric_observations(application_id,id,company_id,series_id,window_start,window_end,value,identity_coverage,attribution_confidence,raw_artifact_id,normalization_revision,normalized_at,fresh_until,trace_id,created_by_kind,created_by_id)
          VALUES(${applicationId},${observationId},${companyId},${seriesId},${`${day}T00:00:00Z`},${day === "2026-10-27" ? "2026-10-28T00:00:00Z" : "2026-10-29T00:00:00Z"},${value},0,0,${artifactId},'google-play-cloud-storage-v4',${`${day}T23:59:00Z`},${`${day}T23:59:00Z`},${observationId},'service','fixture')`;
      }
    }
    const store = new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    );
    const first = await store.advance(applicationId, experimentId, actor);
    expect(first.storeConversionReadout).toMatchObject({
      status: "completed",
      outcome: "target_met",
      coveredDays: 2,
      missingDays: [],
      days: [
        {
          day: "2026-10-27",
          visitors: "0",
          acquisitions: "0",
          ratio: null,
          ratioObservationId: null,
        },
        {
          day: "2026-10-28",
          visitors: "100",
          acquisitions: "20",
          ratio: "0.200000000000",
        },
      ],
      aggregate: {
        visitors: "100",
        acquisitions: "20",
        ratio: "0.200000000000",
      },
      window: { endDay: "2026-10-29", reportingDeadlineDay: "2026-11-05" },
    });
    const events =
      await sql`SELECT sequence FROM experiment_events WHERE application_id=${applicationId}`;
    const replay = await store.advance(applicationId, experimentId, actor);
    expect(replay.storeConversionReadout).toEqual(first.storeConversionReadout);
    expect(
      await sql`SELECT sequence FROM experiment_events WHERE application_id=${applicationId}`,
    ).toHaveLength(events.length);
    expect(
      first.storeConversionReadout?.days.flatMap((day) => [
        ...(day.ratioObservationId ? [day.ratioObservationId] : []),
        day.visitorsObservationId,
        day.acquisitionsObservationId,
      ]),
    ).toEqual(expect.arrayContaining(ids));
    expect(first.status).toBe("draft");
  });

  it("does not treat a never-dispatched pending approval as an external confound", async () => {
    await insertOtherPublication("pending_approval");
    const copyId = await makeBoundExperimentCopy();
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout).toMatchObject({
      status: "completed",
      outcome: "target_met",
      blocker: null,
      missingDays: [],
    });
  });

  it("refuses retroactive binding after publication approval without a window", async () => {
    const [stored] = await sql<Array<{ specification: unknown }>>`
      SELECT specification FROM experiments WHERE application_id=${applicationId} AND id=${experimentId}
    `;
    const original = ExperimentSchema.parse(stored!.specification);
    const lateId = randomUUID();
    const late = ExperimentSchema.parse({
      ...original,
      id: lateId,
      hypothesisId: randomUUID(),
      storeConversionReadout: undefined,
      storeConversionPlan: {
        ...original.storeConversionPlan!,
        planSha256: "e".repeat(64),
        binding: {
          ...original.storeConversionPlan!.binding!,
          requestId: randomUUID(),
          boundAt: "2026-10-26T13:30:00.001Z",
        },
      },
    });
    await sql`INSERT INTO hypotheses(application_id,id,specification,created_at)
      VALUES(${applicationId},${late.hypothesisId},'{}','2026-10-26T13:00:00Z')`;
    await sql`INSERT INTO experiments(application_id,id,hypothesis_id,title,specification,status,created_at,updated_at)
      VALUES(${applicationId},${lateId},${late.hypothesisId},${late.title},${sql.json(late)},'draft',${late.createdAt},${late.updatedAt})`;
    const [approvalTime] = await sql<
      Array<{ binding_preceded_approval: boolean }>
    >`
      SELECT resolved_at > ${late.storeConversionPlan!.binding!.boundAt}::timestamptz AS binding_preceded_approval
        FROM external_action_approvals WHERE application_id=${applicationId} AND id=${approvalId}
    `;
    expect(approvalTime?.binding_preceded_approval).toBe(false);
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, lateId, actor);
    expect(result.storeConversionReadout).toMatchObject({
      status: "blocked",
      publication: null,
      window: null,
      blocker: expect.stringContaining("approval"),
    });
    expect(result.status).toBe("draft");
  });

  it("waits for delayed exports after the fixed horizon, then resolves by the UTC deadline", async () => {
    const [stored] = await sql<Array<{ specification: unknown }>>`
      SELECT specification FROM experiments WHERE application_id=${applicationId} AND id=${experimentId}
    `;
    const original = ExperimentSchema.parse(stored!.specification);
    const savedRows = await sql<
      Array<{
        id: string;
        company_id: string;
        series_id: string;
        window_start: Date;
        window_end: Date;
        value: string;
        identity_coverage: number;
        attribution_confidence: number;
        raw_artifact_id: string;
        normalization_revision: string;
        normalized_at: Date;
        fresh_until: Date;
        trace_id: string;
        created_by_kind: string;
        created_by_id: string;
      }>
    >`
      SELECT id::text,company_id::text,series_id::text,window_start,window_end,value::text,
             identity_coverage,attribution_confidence,raw_artifact_id::text,
             normalization_revision,normalized_at,fresh_until,trace_id::text,
             created_by_kind,created_by_id
        FROM metric_observations WHERE application_id=${applicationId}
         AND window_start='2026-10-28T00:00:00Z'::timestamptz
    `;
    const makeActiveCopy = async () => {
      const id = randomUUID();
      const experiment = ExperimentSchema.parse({
        ...original,
        id,
        hypothesisId: randomUUID(),
        storeConversionReadout: undefined,
        storeConversionPlan: {
          ...original.storeConversionPlan!,
          planSha256: randomUUID()
            .replaceAll("-", "")
            .padEnd(64, "a")
            .slice(0, 64),
          binding: {
            ...original.storeConversionPlan!.binding!,
            requestId: randomUUID(),
          },
        },
      });
      await sql`INSERT INTO hypotheses(application_id,id,specification,created_at)
        VALUES(${applicationId},${experiment.hypothesisId},'{}','2026-10-25T00:00:00Z')`;
      await sql`INSERT INTO experiments(application_id,id,hypothesis_id,title,specification,status,created_at,updated_at)
        VALUES(${applicationId},${id},${experiment.hypothesisId},${experiment.title},${sql.json(experiment)},'draft',${experiment.createdAt},${experiment.updatedAt})`;
      return id;
    };
    const restoreSecondDay = async () => {
      for (const row of savedRows)
        await sql`INSERT INTO metric_observations(application_id,id,company_id,series_id,window_start,window_end,value,identity_coverage,attribution_confidence,raw_artifact_id,normalization_revision,normalized_at,fresh_until,trace_id,created_by_kind,created_by_id)
          VALUES(${applicationId},${row.id},${row.company_id},${row.series_id},${row.window_start},${row.window_end},${row.value},${row.identity_coverage},${row.attribution_confidence},${row.raw_artifact_id},${row.normalization_revision},${row.normalized_at},${row.fresh_until},${row.trace_id},${row.created_by_kind},${row.created_by_id})`;
    };

    const lateId = await makeActiveCopy();
    await sql`DELETE FROM metric_observations WHERE application_id=${applicationId}
      AND window_start='2026-10-28T00:00:00Z'::timestamptz`;
    const store = new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    );
    const waiting = await store.advance(applicationId, lateId, actor);
    expect(waiting.storeConversionReadout).toMatchObject({
      status: "collecting",
      outcome: null,
      missingDays: ["2026-10-28"],
      window: { endDay: "2026-10-29", reportingDeadlineDay: "2026-11-05" },
    });
    await restoreSecondDay();
    currentTime = new Date("2026-10-30T00:00:00Z");
    const arrived = await store.advance(applicationId, lateId, actor);
    expect(arrived.storeConversionReadout).toMatchObject({
      status: "completed",
      outcome: "target_met",
    });

    const deadlineId = await makeActiveCopy();
    await sql`DELETE FROM metric_observations WHERE application_id=${applicationId}
      AND window_start='2026-10-28T00:00:00Z'::timestamptz`;
    currentTime = new Date("2026-11-04T23:59:59.999Z");
    const beforeDeadline = await store.advance(
      applicationId,
      deadlineId,
      actor,
    );
    expect(beforeDeadline.storeConversionReadout).toMatchObject({
      status: "collecting",
      outcome: null,
      missingDays: ["2026-10-28"],
    });
    currentTime = new Date("2026-11-05T00:00:00Z");
    const expired = await store.advance(applicationId, deadlineId, actor);
    expect(expired.storeConversionReadout).toMatchObject({
      status: "completed",
      outcome: "inconclusive",
      missingDays: ["2026-10-28"],
      completedAt: "2026-11-05T00:00:00.000Z",
    });
  });

  it("counts only the newest complete revised same-artifact tuple once and excludes the open day", async () => {
    const copyId = await makeBoundExperimentCopy();
    const tuple = [
      ["store_listing_visitors", "count", "10"],
      ["store_listing_acquisitions", "count", "3"],
      ["store_listing_conversion_rate", "ratio", "0.3"],
    ] as const;
    await insertDailyExport("2026-10-27", tuple);
    await insertDailyExport("2026-10-28", tuple);
    await insertDailyExport("2026-10-29", [
      ["store_listing_visitors", "count", "999"],
      ["store_listing_acquisitions", "count", "999"],
      ["store_listing_conversion_rate", "ratio", "1"],
    ]);
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout).toMatchObject({
      status: "completed",
      outcome: "inconclusive",
      coveredDays: 2,
      missingDays: [],
      aggregate: { visitors: "20", acquisitions: "6", ratio: "0.300000000000" },
      days: [
        { day: "2026-10-27", visitors: "10", acquisitions: "3" },
        { day: "2026-10-28", visitors: "10", acquisitions: "3" },
      ],
    });
    expect(result.status).toBe("draft");
    expect(result.decision).toBe("pending");
  });

  it("does not admit an unmatched newest export tuple or silently fill the day", async () => {
    const copyId = await makeBoundExperimentCopy();
    await insertDailyExport(
      "2026-10-27",
      [["store_listing_visitors", "count", "999"]],
      "2026-10-28T00:00:01Z",
    );
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout).toMatchObject({
      status: "completed",
      outcome: "inconclusive",
      coveredDays: 1,
      missingDays: ["2026-10-27"],
      aggregate: { visitors: "10", acquisitions: "3" },
    });
  });

  it("blocks a still-executing package publication that began before the tracked publication", async () => {
    const copyId = await makeBoundExperimentCopy();
    const otherActionId = await insertOtherPublication(
      "executing",
      "2026-10-26T12:00:00Z",
    );
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout).toMatchObject({
      status: "blocked",
      outcome: null,
      blocker: expect.stringContaining("executing"),
    });
    await sql`UPDATE external_actions SET status='failed',execution_lease_id=NULL,
      execution_lease_expires_at=NULL,completed_at=now()
      WHERE application_id=${applicationId} AND id=${otherActionId}`;
  });

  it("holds a reconciling package publication until its outcome is explicitly resolved", async () => {
    const copyId = await makeBoundExperimentCopy();
    const otherActionId = await insertOtherPublication(
      "reconciling",
      "2026-10-26T12:00:00Z",
    );
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout).toMatchObject({
      status: "blocked",
      outcome: null,
      completedAt: null,
      blocker: expect.stringContaining("publication"),
    });
    expect(result.status).toBe("draft");
    expect(result.decision).toBe("pending");
    await sql`UPDATE external_actions SET status='failed',completed_at=now()
      WHERE application_id=${applicationId} AND id=${otherActionId}`;
    const resolved = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(resolved.storeConversionReadout?.status).not.toBe("blocked");
  });

  it.each(["succeeded", "reconciling"])(
    "keeps an overlapping %s publication in the correct certainty state",
    async (actionStatus) => {
      const copyId = await makeBoundExperimentCopy();
      const otherActionId = await insertOtherPublication(actionStatus);
      const result = await new PostgresStoreConversionReadoutStore(
        sql,
        () => currentTime,
      ).advance(applicationId, copyId, actor);
      expect(result.storeConversionReadout).toMatchObject({
        status: actionStatus === "reconciling" ? "blocked" : "completed",
        outcome: actionStatus === "reconciling" ? null : "inconclusive",
        blocker: expect.stringContaining("publication"),
      });
      expect(result.status).toBe("draft");
      expect(result.decision).toBe("pending");
      await sql`UPDATE external_actions SET status='failed',completed_at=now()
        WHERE application_id=${applicationId} AND id=${otherActionId}`;
    },
  );

  it("shows successful discovery separately from pre-window reporting coverage", async () => {
    await clearFixtureExports();
    currentTime = new Date("2026-10-29T12:00:00.000Z");
    const copyId = await makeBoundExperimentCopy();
    const feed = await prepareDiscoveryFeed(["2026-10-24"]);
    await insertDailyExport(
      "2026-10-24",
      [
        ["store_listing_visitors", "count", "20"],
        ["store_listing_acquisitions", "count", "4"],
        ["store_listing_conversion_rate", "ratio", "0.2"],
      ],
      "2026-10-24T23:59:00Z",
      feed.stream,
    );
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout?.reportingCoverage).toMatchObject({
      sourceState: "source_unavailable",
      lastAttemptStatus: "healthy",
      lastSuccessAt: "2026-10-29T12:00:00.000Z",
      latestReportingDay: "2026-10-24",
      latestCanonicalDay: "2026-10-24",
      nextNeededClosedDay: "2026-10-27",
    });
  });

  it("marks raw reporting for a missing day as a processing mismatch", async () => {
    await clearFixtureExports();
    currentTime = new Date("2026-10-29T12:00:00.000Z");
    const copyId = await makeBoundExperimentCopy();
    const feed = await prepareDiscoveryFeed([
      "2026-10-27",
      "2026-10-29",
      "2026-10-30",
    ]);
    const olderMalformedContent = JSON.stringify({
      normalization: {
        revision: "unsupported-revision",
        derivedDays: ["2026-10-28"],
      },
    });
    await sql`INSERT INTO raw_artifacts(
      application_id,id,company_id,provider,stream,source_id,media_type,
      encoding,content,content_sha256,byte_size,collected_at,sensitivity,
      trace_id,created_by_kind,created_by_id
    ) VALUES(
      ${applicationId},${randomUUID()},${companyId},'google-play-cloud-storage',
      ${feed.stream},'older-malformed','application/json','utf8',
      ${olderMalformedContent},${"f".repeat(64)},${Buffer.byteLength(olderMalformedContent)},
      '2026-10-28T12:00:00.000Z','internal',${randomUUID()},'service','integration-test'
    )`;
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout?.reportingCoverage).toMatchObject({
      sourceState: "processing_mismatch",
      latestReportingDay: "2026-10-27",
      latestReportingArtifactId: feed.artifactId,
      latestCanonicalDay: null,
      nextNeededClosedDay: "2026-10-27",
    });
  });

  it.each([
    ["checksum", { contentHash: "f".repeat(64) }],
    [
      "summary",
      {
        content: JSON.stringify({
          normalization: {
            revision: "google-play-cloud-storage-v4",
            derivedDays: ["2026-10-27", "invalid-day"],
          },
        }),
      },
    ],
  ])("keeps invalid %s summaries unknown", async (_label, options) => {
    await clearFixtureExports();
    currentTime = new Date("2026-10-29T12:00:00.000Z");
    const copyId = await makeBoundExperimentCopy();
    await prepareDiscoveryFeed(["2026-10-27"], options);
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout?.reportingCoverage).toMatchObject({
      sourceState: "unknown",
      latestReportingDay: null,
      nextNeededClosedDay: "2026-10-27",
    });
  });

  it("retains the last success independently from a failed latest attempt", async () => {
    await clearFixtureExports();
    currentTime = new Date("2026-10-29T12:00:00.000Z");
    const copyId = await makeBoundExperimentCopy();
    await prepareDiscoveryFeed(["2026-10-24"], {
      status: "failed",
      errorCode: "store_report.unavailable",
      lastSuccessAt: "2026-10-28T10:00:00.000Z",
    });
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout?.reportingCoverage).toMatchObject({
      sourceState: "source_unavailable",
      lastAttemptStatus: "failed",
      lastAttemptErrorCode: "store_report.unavailable",
      lastAttemptAt: "2026-10-29T12:00:00.000Z",
      lastSuccessAt: "2026-10-28T10:00:00.000Z",
    });
  });

  it("ignores a foreign application's discovery cursor and raw artifact", async () => {
    await clearFixtureExports();
    currentTime = new Date("2026-10-29T12:00:00.000Z");
    const copyId = await makeBoundExperimentCopy();
    const foreignApplicationId = randomUUID();
    const foreignConnectionId = randomUUID();
    const accountIdentity =
      "buckets/pubsite_prod_123/applications/com.example.readout";
    const stream = `store.discovery.${foreignConnectionId}`;
    const cursorValue = {
      connectionId: foreignConnectionId,
      accountIdentity,
      reportKind: "discovery",
      windowStart: "2026-10-01",
      windowEnd: "2026-10-29",
      watermarkExclusive: "2026-10-29T00:00:00.000Z",
      overlapDays: 5,
      reportingLagDays: 3,
      rowCount: 1,
      noData: false,
      privacyCaveat: "fixture",
      coverageCaveat: "fixture",
    };
    await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros)
      VALUES(${foreignApplicationId},${companyId},${`foreign-${foreignApplicationId.slice(0, 8)}`},'Foreign fixture','active',1000000)`;
    await sql`INSERT INTO integration_connections(
      id,company_id,application_id,scope,provider,display_name,capabilities,
      granted_scopes,account_identity,manifest_revision,enabled,created_by
    ) VALUES(
      ${foreignConnectionId},${companyId},${foreignApplicationId},'application',
      'google-play-cloud-storage','Foreign fixture','["measurement.collect.store_reports"]'::jsonb,'[]'::jsonb,
      ${accountIdentity},'fixture/v1',true,'integration-test'
    )`;
    await sql`INSERT INTO collection_cursors(
      application_id,id,company_id,provider,stream,cursor,cursor_sha256,
      last_attempt_at,last_success_at,fresh_until,status,provenance,trace_id,
      created_by_kind,created_by_id,version
    ) VALUES(
      ${foreignApplicationId},${randomUUID()},${companyId},'google-play-cloud-storage',
      ${stream},${sql.json(cursorValue)},${canonicalSha256(cursorValue)},
      ${currentTime.toISOString()},${currentTime.toISOString()},
      ${new Date(currentTime.getTime() + 72 * 60 * 60 * 1000).toISOString()},'healthy','[]'::jsonb,
      ${randomUUID()},'service','integration-test',1
    )`;
    const content = JSON.stringify({
      normalization: {
        revision: "google-play-cloud-storage-v4",
        derivedDays: ["2026-10-27"],
      },
    });
    await sql`INSERT INTO raw_artifacts(
      application_id,id,company_id,provider,stream,source_id,media_type,
      encoding,content,content_sha256,byte_size,collected_at,sensitivity,
      trace_id,created_by_kind,created_by_id
    ) VALUES(
      ${foreignApplicationId},${randomUUID()},${companyId},'google-play-cloud-storage',
      ${stream},'foreign-source','application/json','utf8',${content},
      ${createHash("sha256").update(content).digest("hex")},${Buffer.byteLength(content)},
      ${currentTime.toISOString()},'internal',${randomUUID()},'service','integration-test'
    )`;
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout?.reportingCoverage).toMatchObject({
      sourceState: "unknown",
      discoveryCursorId: null,
      latestReportingDay: null,
      nextNeededClosedDay: "2026-10-27",
    });
  });

  it("excludes an open UTC day and does not rewrite unchanged diagnostics", async () => {
    await clearFixtureExports();
    currentTime = new Date("2026-10-27T12:00:00.000Z");
    const copyId = await makeBoundExperimentCopy();
    await prepareDiscoveryFeed([]);
    const store = new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    );
    const first = await store.advance(applicationId, copyId, actor);
    expect(first.storeConversionReadout?.reportingCoverage).toMatchObject({
      sourceState: "unknown",
      nextNeededClosedDay: null,
    });
    const [initial] = await sql<Array<{ version: number }>>`
      SELECT version FROM experiments WHERE application_id=${applicationId} AND id=${copyId}
    `;
    currentTime = new Date("2026-10-27T18:00:00.000Z");
    const second = await store.advance(applicationId, copyId, actor);
    const [after] = await sql<Array<{ version: number }>>`
      SELECT version FROM experiments WHERE application_id=${applicationId} AND id=${copyId}
    `;
    expect(second.storeConversionReadout?.reportingCoverage?.asOf).toBe(
      first.storeConversionReadout?.reportingCoverage?.asOf,
    );
    expect(after?.version).toBe(initial?.version);
    currentTime = new Date("2026-11-05T00:00:00.000Z");
  });

  it("refreshes the diagnostic as-of time once the UTC date changes", async () => {
    await clearFixtureExports();
    currentTime = new Date("2026-10-29T12:00:00.000Z");
    const copyId = await makeBoundExperimentCopy();
    await prepareDiscoveryFeed(["2026-10-24"]);
    const store = new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    );
    const first = await store.advance(applicationId, copyId, actor);
    const [initial] = await sql<Array<{ version: number }>>`
      SELECT version FROM experiments WHERE application_id=${applicationId} AND id=${copyId}
    `;
    currentTime = new Date("2026-10-30T12:00:00.000Z");
    const second = await store.advance(applicationId, copyId, actor);
    const [after] = await sql<Array<{ version: number }>>`
      SELECT version FROM experiments WHERE application_id=${applicationId} AND id=${copyId}
    `;
    expect(second.storeConversionReadout?.reportingCoverage).toMatchObject({
      asOf: "2026-10-30T12:00:00.000Z",
      sourceState: "source_unavailable",
      latestReportingDay: "2026-10-24",
      nextNeededClosedDay: "2026-10-27",
    });
    expect(first.storeConversionReadout?.reportingCoverage?.asOf).toBe(
      "2026-10-29T12:00:00.000Z",
    );
    expect(after?.version).toBe((initial?.version ?? 0) + 1);
    currentTime = new Date("2026-11-05T00:00:00.000Z");
  });

  it("does not confound unchanged content when a later snapshot has a new source revision", async () => {
    const previousTime = currentTime;
    currentTime = new Date("2026-10-30T00:00:00.000Z");
    try {
      await clearFixtureExports();
      const copyId = await makeBoundExperimentCopy();
      const [published] = await sql<
        Array<{ content: unknown; revision_sha256: string }>
      >`
        SELECT content,revision_sha256 FROM store_listing_snapshots
        WHERE application_id=${applicationId} AND id=${snapshotId}
      `;
      const [approved] = await sql<Array<{ content: unknown }>>`
        SELECT request #> '{proposal,targetContent}' AS content
        FROM external_actions
        WHERE application_id=${applicationId} AND id=${actionId}
      `;
      if (!published || !approved)
        throw new Error("Missing approved publication fixture");
      const approvedContent = StoreListingContentSchema.parse(approved.content);
      const publishedContent = StoreListingContentSchema.parse(
        published.content,
      );
      expect(publishedContent).toEqual(approvedContent);

      const later = await insertLaterListingSnapshot(
        publishedContent,
        "later-listing-source-revision",
      );
      const [retained] = await sql<
        Array<{ content: unknown; revision_sha256: string }>
      >`
        SELECT content,revision_sha256 FROM store_listing_snapshots
        WHERE application_id=${applicationId} AND id=${later.id}
      `;
      if (!retained) throw new Error("Missing later listing snapshot fixture");
      expect(StoreListingContentSchema.parse(retained.content)).toEqual(
        approvedContent,
      );
      expect(
        storeListingContentSha256(
          StoreListingContentSchema.parse(retained.content),
        ),
      ).toBe(storeListingContentSha256(approvedContent));
      expect(retained.revision_sha256).not.toBe(published.revision_sha256);
      expect(later.revisionSha256).toBe(retained.revision_sha256);

      const result = await new PostgresStoreConversionReadoutStore(
        sql,
        () => currentTime,
      ).advance(applicationId, copyId, actor);
      expect(result.storeConversionReadout).toMatchObject({
        status: "collecting",
        planSha256: "c".repeat(64),
        window: {
          startDay: "2026-10-27",
          endDay: "2026-10-29",
          reportingDeadlineDay: "2026-11-05",
          durationDays: 2,
        },
        coveredDays: 0,
        missingDays: ["2026-10-27", "2026-10-28"],
        aggregate: null,
        collectionFreshness: "unknown",
        blocker:
          "The fixed measurement window is complete; waiting for missing exports through 2026-11-05 UTC.",
        outcome: null,
        completedAt: null,
        learning: null,
      });
      expect(result.status).toBe("draft");
      expect(result.decision).toBe("pending");

      const [stored] = await sql<Array<{ specification: unknown }>>`
        SELECT specification FROM experiments
        WHERE application_id=${applicationId} AND id=${copyId}
      `;
      const persisted = ExperimentSchema.parse(stored?.specification);
      expect(persisted.status).toBe("draft");
      expect(persisted.decision).toBe("pending");
      expect(persisted.storeConversionReadout).toEqual(
        result.storeConversionReadout,
      );
    } finally {
      currentTime = previousTime;
    }
  });

  it("retains a real post-publication locale field change as a known confound", async () => {
    const copyId = await makeBoundExperimentCopy();
    const [published] = await sql<Array<{ content: unknown }>>`
      SELECT content FROM store_listing_snapshots
      WHERE application_id=${applicationId} AND id=${snapshotId}
    `;
    if (!published) throw new Error("Missing publication snapshot fixture");
    const content = StoreListingContentSchema.parse(published.content);
    const driftedContent = StoreListingContentSchema.parse({
      ...content,
      localizations: content.localizations.map((localization) =>
        localization.locale === "en-US"
          ? { ...localization, shortDescription: "Changed after publication" }
          : localization,
      ),
    });
    await insertLaterListingSnapshot(
      driftedContent,
      "later-listing-source-revision",
    );

    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout).toMatchObject({
      status: "completed",
      outcome: "inconclusive",
      blocker: expect.stringContaining("snapshot"),
    });
  });

  it("treats a malformed post-publication snapshot as a known confound", async () => {
    const copyId = await makeBoundExperimentCopy();
    const [versionRow] = await sql<Array<{ version: number }>>`
      SELECT COALESCE(MAX(version), 0) + 1 AS version
      FROM store_listing_snapshots
      WHERE application_id = ${applicationId}
        AND platform = 'google_play' AND external_app_id = 'com.example.readout'
    `;
    if (!versionRow) throw new Error("Could not allocate snapshot version");
    await sql`INSERT INTO store_listing_snapshots(application_id,id,platform,external_app_id,version,source_revision,revision_sha256,content,collected_at,request_sha256,request_id,created_by)
      VALUES(${applicationId},${randomUUID()},'google_play','com.example.readout',${versionRow.version},'later-revision',${"f".repeat(64)},'{}'::jsonb,'2026-10-28T12:00:00Z',${"e".repeat(64)},${randomUUID()},'fixture')`;
    const result = await new PostgresStoreConversionReadoutStore(
      sql,
      () => currentTime,
    ).advance(applicationId, copyId, actor);
    expect(result.storeConversionReadout).toMatchObject({
      status: "completed",
      outcome: "inconclusive",
      blocker: expect.stringContaining("snapshot"),
    });
  });
});
