import { EvidenceIdSchema, IdempotencyKeySchema } from "@lantern/contracts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  ApplicationConfigurationSchema,
  customerVoiceCollectionCapability,
  googlePlayConsoleProvider,
  googlePlayListingCollectionCapability,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
  type CustomerVoiceEvidenceContent,
} from "../../contracts/src/index.js";
import {
  parseCompanyDefinition,
  type Evidence,
  type MemoryRecord,
} from "@lantern/company-model";
import { createLogger } from "@lantern/observability";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canonicalSha256 } from "../../db/src/canonical-json.js";
import { PostgresCustomerVoiceStore } from "../../db/src/customer-voice-store.js";
import { PostgresStoreListingStore } from "../../db/src/store-listing-store.js";
import { RankedCompanyMemory } from "../src/ranked-memory.js";
import { MemoryPolicyError, PostgresCompanyMemory } from "../src/index.js";

const databaseUrl = databaseUrlForTests();
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const accountIdentity = "applications/com.example.ownedreviews";
const externalAppId = "com.example.ownedreviews";

if (!databaseUrl) {
  describe.skip("owned-review memory PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_owned_review_memory_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
  let sql: ReturnType<typeof postgres>;
  let memory: PostgresCompanyMemory;
  let voice: PostgresCustomerVoiceStore;
  let listings: PostgresStoreListingStore;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql`SELECT pg_advisory_lock(724651987)`;
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      for (const name of readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/u.test(name))
        .sort()) {
        await sql.unsafe(readFileSync(new URL(name, directory), "utf8"));
      }
    } finally {
      await sql`SELECT pg_advisory_unlock(724651987)`;
    }
    memory = new PostgresCompanyMemory(sql);
    voice = new PostgresCustomerVoiceStore(sql);
    listings = new PostgresStoreListingStore(sql);
  }, 30_000);

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("captures through the canonical listing path and rechecks current source before PostgreSQL and ranked use", async () => {
    const fixture = await captureObservation(4);
    const record = memoryRecord({
      ...fixture,
      evidenceIds: [fixture.listingEvidenceId, fixture.derivedEvidenceId],
      confidence: 0.99,
    });
    await memory.retain(record);
    const healthyRecord = memoryRecord({
      applicationId: fixture.applicationId,
      evidenceIds: [fixture.listingEvidenceId],
      confidence: 0.7,
      content: "A healthy memory supported by ordinary listing evidence",
    });
    await memory.retain(healthyRecord);
    const companyScoped = memoryRecord({
      applicationId: null,
      scope: "company",
      scopeId: null,
      evidenceIds: [fixture.listingEvidenceId],
    });
    await expect(memory.retain(companyScoped)).resolves.toMatchObject({
      id: companyScoped.id,
    });

    const query = {
      companyId,
      applicationId: fixture.applicationId,
      temporalContext: "2026-10-19T00:00:00.000Z",
    };
    await expect(memory.recall(query)).resolves.toMatchObject([
      {
        id: record.id,
        evidenceIds: [fixture.listingEvidenceId, fixture.derivedEvidenceId],
      },
      { id: healthyRecord.id },
    ]);
    await expect(memory.hydrate([record.id], query)).resolves.toMatchObject([
      { id: record.id },
    ]);
    const ranked = rankedMemory(record.id);
    await expect(
      ranked.recall({ ...query, text: "owned review rating" }),
    ).resolves.toMatchObject([{ id: record.id, recall: { score: 0.9 } }]);

    const current = await isCurrent(
      fixture.applicationId,
      fixture.derivedEvidenceId,
    );
    expect(current).toBe(true);
    const serialized = JSON.stringify(await memory.hydrate([record.id], query));
    expect(serialized).not.toContain("full_content");
    expect(serialized).not.toContain("sourceEvidenceRefs");
    expect(serialized).not.toContain("A harmless owned-review fixture");

    await sql`UPDATE integration_connections SET enabled = false
      WHERE application_id = ${fixture.applicationId}
        AND id = ${fixture.voiceConnectionId}`;
    await expect(memory.recall(query)).resolves.toMatchObject([
      { id: healthyRecord.id },
    ]);
    await expect(memory.hydrate([record.id], query)).resolves.toEqual([]);
    await expect(memory.recall({ ...query, limit: 1 })).resolves.toMatchObject([
      { id: healthyRecord.id },
    ]);
    await expect(
      memory.hydrate([record.id, healthyRecord.id], { ...query, limit: 1 }),
    ).resolves.toMatchObject([{ id: healthyRecord.id }]);
    await expect(
      ranked.recall({ ...query, text: "owned review rating" }),
    ).resolves.toEqual([]);
    await expect(
      isCurrent(fixture.applicationId, fixture.derivedEvidenceId),
    ).resolves.toBe(false);

    const before = await sideEffectCounts(record.id);
    await expect(memory.retain(record)).rejects.toBeInstanceOf(
      MemoryPolicyError,
    );
    await expect(
      memory.retain({
        ...record,
        content: "A benign replay of an old belief",
        evidenceIds: [fixture.listingEvidenceId],
      }),
    ).rejects.toBeInstanceOf(MemoryPolicyError);
    const after = await sideEffectCounts(record.id);
    expect(after).toEqual(before);

    const correction = memoryRecord({
      applicationId: fixture.applicationId,
      evidenceIds: [fixture.listingEvidenceId],
      supersedesId: record.id,
      content: "A scoped correction based on current listing evidence",
    });
    await expect(
      memory.supersede(record.id, correction),
    ).resolves.toMatchObject({
      id: correction.id,
    });
    await sql`UPDATE integration_connections SET enabled = true
      WHERE application_id = ${fixture.applicationId}
        AND id = ${fixture.voiceConnectionId}`;
  });

  it("invalidates historical invalid-rating lineage through a later valid privacy target exactly once", async () => {
    const fixture = await captureObservation(0);
    const record = memoryRecord({
      ...fixture,
      evidenceIds: [fixture.listingEvidenceId, fixture.derivedEvidenceId],
    });
    await memory.retain(record);
    await expect(
      isCurrent(fixture.applicationId, fixture.derivedEvidenceId),
    ).resolves.toBe(true);

    const invalidRatingTarget = {
      companyId,
      applicationId: fixture.applicationId,
      request: {
        requestId: randomUUID(),
        evidenceId: fixture.sourceEvidenceId,
        action: "delete" as const,
        reason: "Invalid ratings cannot be privacy targets",
      },
      requestedBy: "fixture-operator",
    };
    const [beforeInvalidTarget] = await sql<
      Array<{ current_evidence_id: string; requests: number }>
    >`
      SELECT item.current_evidence_id::text,
             (SELECT count(*)::int FROM customer_voice_privacy_requests) AS requests
        FROM customer_voice_items item
       WHERE item.application_id = ${fixture.applicationId}
         AND item.current_evidence_id = ${fixture.sourceEvidenceId}`;
    expect(beforeInvalidTarget).toMatchObject({
      current_evidence_id: fixture.sourceEvidenceId,
      requests: 0,
    });
    await expect(
      voice.requestPrivacyAction(invalidRatingTarget),
    ).rejects.toThrow();
    const [afterInvalidTarget] = await sql<
      Array<{ current_evidence_id: string; requests: number }>
    >`
      SELECT item.current_evidence_id::text,
             (SELECT count(*)::int FROM customer_voice_privacy_requests) AS requests
        FROM customer_voice_items item
       WHERE item.application_id = ${fixture.applicationId}
         AND item.current_evidence_id = ${fixture.sourceEvidenceId}`;
    expect(afterInvalidTarget).toEqual(beforeInvalidTarget);

    const newerEvidenceId = randomUUID();
    const runId = await createVoiceRun(
      fixture.applicationId,
      fixture.voiceConnectionId,
    );
    const newer = voiceEvidence({
      applicationId: fixture.applicationId,
      evidenceId: newerEvidenceId,
      runId,
      externalKeySha256: fixture.externalKeySha256,
      rating: 4,
      observedAt: new Date(Date.now() + 1_000).toISOString(),
    });
    await expect(
      voice.recordItem({
        companyId,
        applicationId: fixture.applicationId,
        provider: googlePlayConsoleProvider,
        stream: `customer_voice.app_review.${fixture.voiceConnectionId}`,
        connectionId: fixture.voiceConnectionId,
        externalKeySha256: fixture.externalKeySha256,
        evidence: newer,
        lifecycle: "active",
        sourceUpdatedAt: newer.observedAt,
        seenAt: newer.observedAt,
      }),
    ).resolves.toBe("updated");

    await expect(
      memory.recall({ companyId, applicationId: fixture.applicationId }),
    ).resolves.toEqual([]);
    const [beforePrivacy] = await sql<
      Array<{
        invalidated_at: Date | null;
        outbox: number;
        invalidations: number;
      }>
    >`
      SELECT memory.invalidated_at,
             (SELECT count(*)::int FROM memory_outbox WHERE memory_id = memory.id) AS outbox,
             (SELECT count(*)::int FROM memory_outbox
               WHERE memory_id = memory.id AND operation = 'invalidate') AS invalidations
        FROM memory_records memory WHERE memory.id = ${record.id}`;
    expect(beforePrivacy).toMatchObject({
      invalidated_at: null,
      outbox: 1,
      invalidations: 0,
    });

    const request = {
      companyId,
      applicationId: fixture.applicationId,
      request: {
        requestId: randomUUID(),
        evidenceId: newerEvidenceId,
        action: "delete" as const,
        reason: "Remove this customer voice source",
      },
      requestedBy: "fixture-operator",
    };
    const applied = await voice.requestPrivacyAction(request);
    expect(applied.invalidatedMemoryCount).toBe(1);
    await expect(voice.requestPrivacyAction(request)).resolves.toEqual(applied);
    await expect(
      memory.recall({ companyId, applicationId: fixture.applicationId }),
    ).resolves.toEqual([]);
    await expect(
      memory.hydrate([record.id], {
        companyId,
        applicationId: fixture.applicationId,
      }),
    ).resolves.toEqual([]);
    const counts = await sideEffectCounts(record.id);
    expect(counts).toEqual({ memories: 1, events: 1, outbox: 2, links: 2 });
    const [afterPrivacy] = await sql<
      Array<{
        invalidated_at: Date | null;
        outbox: number;
        invalidations: number;
      }>
    >`
      SELECT memory.invalidated_at,
             (SELECT count(*)::int FROM memory_outbox WHERE memory_id = memory.id) AS outbox,
             (SELECT count(*)::int FROM memory_outbox
               WHERE memory_id = memory.id AND operation = 'invalidate') AS invalidations
        FROM memory_records memory WHERE memory.id = ${record.id}`;
    expect(afterPrivacy?.invalidated_at).toBeInstanceOf(Date);
    expect(afterPrivacy).toMatchObject({ outbox: 2, invalidations: 1 });
    const [privacy] = await sql<Array<{ invalidated_memory_count: number }>>`
      SELECT invalidated_memory_count FROM customer_voice_privacy_requests
       WHERE request_id = ${request.request.requestId}`;
    expect(privacy?.invalidated_memory_count).toBe(1);
  });

  it("privacy-invalidates a legacy company memory linked to a derived observation", async () => {
    const fixture = await captureObservation(4);
    const legacyCompanyMemory = memoryRecord({
      applicationId: null,
      scope: "company",
      scopeId: null,
      evidenceIds: [fixture.listingEvidenceId],
      content: "A legacy company memory with an owned-review citation",
    });
    await memory.retain(legacyCompanyMemory);
    await sql`UPDATE memory_records
      SET evidence_ids = array_append(evidence_ids, ${fixture.derivedEvidenceId}::uuid)
      WHERE id = ${legacyCompanyMemory.id}`;
    await sql`INSERT INTO memory_evidence (memory_id, evidence_id)
      VALUES (${legacyCompanyMemory.id}, ${fixture.derivedEvidenceId})`;

    const unrelatedCompanyMemory = memoryRecord({
      applicationId: null,
      scope: "company",
      scopeId: null,
      evidenceIds: [fixture.listingEvidenceId],
      content: "An ordinary company memory remains available",
    });
    await memory.retain(unrelatedCompanyMemory);

    const unrelatedApplicationId = randomUUID();
    const unrelatedEvidenceId = randomUUID();
    const unrelatedContent = { kind: "ordinary_memory_test_evidence" };
    await sql`INSERT INTO applications (
      id, company_id, slug, name, status, default_monthly_budget_micros
    ) VALUES (
      ${unrelatedApplicationId}, ${companyId}, ${`memory-${unrelatedApplicationId}`},
      'Unrelated application fixture', 'active', 1000000
    )`;
    await sql`INSERT INTO evidence_records (
      application_id, id, company_id, source, observed_at, content,
      content_sha256, confidence, sensitivity, provenance, trace_id,
      created_by_kind, created_by_id
    ) VALUES (
      ${unrelatedApplicationId}, ${unrelatedEvidenceId}, ${companyId},
      'memory-test', now(), ${sql.json(unrelatedContent)},
      ${canonicalSha256(unrelatedContent)}, 1, 'internal', '[]', ${randomUUID()},
      'service', 'memory-test'
    )`;
    const unrelatedApplicationMemory = memoryRecord({
      applicationId: unrelatedApplicationId,
      evidenceIds: [unrelatedEvidenceId],
      content: "An unrelated application memory remains available",
    });
    await memory.retain(unrelatedApplicationMemory);

    const query = {
      companyId,
      applicationId: fixture.applicationId,
      includeCompanyMemory: true,
    };
    const before = await memory.recall(query);
    expect(before.map(({ id }) => id)).not.toContain(legacyCompanyMemory.id);
    expect(before.map(({ id }) => id)).toContain(unrelatedCompanyMemory.id);
    const beforeState = await sideEffectCounts(legacyCompanyMemory.id);
    expect(beforeState).toEqual({
      memories: 1,
      events: 1,
      outbox: 1,
      links: 2,
    });

    const request = {
      companyId,
      applicationId: fixture.applicationId,
      request: {
        requestId: randomUUID(),
        evidenceId: fixture.sourceEvidenceId,
        action: "delete" as const,
        reason: "Remove this customer voice source",
      },
      requestedBy: "fixture-operator",
    };
    const applied = await voice.requestPrivacyAction(request);
    expect(applied.invalidatedMemoryCount).toBe(1);
    await expect(voice.requestPrivacyAction(request)).resolves.toEqual(applied);

    const after = await memory.recall(query);
    expect(after.map(({ id }) => id)).not.toContain(legacyCompanyMemory.id);
    expect(after.map(({ id }) => id)).toContain(unrelatedCompanyMemory.id);
    await expect(
      memory.recall({ companyId, applicationId: unrelatedApplicationId }),
    ).resolves.toMatchObject([{ id: unrelatedApplicationMemory.id }]);
    const [afterState] = await sql<
      Array<{
        invalidated_at: Date | null;
        invalidation_reason: string | null;
        invalidations: number;
        outbox: number;
      }>
    >`
      SELECT memory.invalidated_at, memory.invalidation_reason,
             (SELECT count(*)::int FROM memory_outbox
               WHERE memory_id = memory.id AND operation = 'invalidate') AS invalidations,
             (SELECT count(*)::int FROM memory_outbox WHERE memory_id = memory.id) AS outbox
        FROM memory_records memory WHERE memory.id = ${legacyCompanyMemory.id}`;
    expect(afterState?.invalidated_at).toBeInstanceOf(Date);
    expect(afterState).toMatchObject({
      invalidation_reason: "customer_voice_privacy:delete",
      invalidations: 1,
      outbox: 2,
    });
    const [privacy] = await sql<Array<{ invalidated_memory_count: number }>>`
      SELECT invalidated_memory_count FROM customer_voice_privacy_requests
       WHERE request_id = ${request.request.requestId}`;
    expect(privacy?.invalidated_memory_count).toBe(1);
  });

  it("invalidates a canonical 501st overflow witness without affecting another application", async () => {
    const fixture = await captureObservation(4, 501);
    const [observation] = await sql<
      Array<{ overflow_evidence_id: string; is_overflow: boolean }>
    >`
      SELECT full_content->'overflowEvidenceRef'->>'evidenceId' AS overflow_evidence_id,
             source.is_overflow
        FROM store_listing_owned_review_observations observation
        JOIN store_listing_owned_review_sources source
          ON source.application_id = observation.application_id
         AND source.snapshot_id = observation.snapshot_id
         AND source.evidence_id = (observation.full_content->'overflowEvidenceRef'->>'evidenceId')::uuid
       WHERE observation.application_id = ${fixture.applicationId}
         AND observation.evidence_id = ${fixture.derivedEvidenceId}`;
    expect(observation).toEqual({
      overflow_evidence_id: fixture.sourceEvidenceId,
      is_overflow: true,
    });

    const record = memoryRecord({
      applicationId: fixture.applicationId,
      derivedEvidenceId: fixture.derivedEvidenceId,
    });
    await memory.retain(record);
    const unrelatedApplicationId = randomUUID();
    const unrelatedEvidenceId = randomUUID();
    const unrelatedContent = { kind: "ordinary_memory_test_evidence" };
    await sql`INSERT INTO applications (
      id, company_id, slug, name, status, default_monthly_budget_micros
    ) VALUES (
      ${unrelatedApplicationId}, ${companyId}, ${`memory-${unrelatedApplicationId}`},
      'Unrelated application fixture', 'active', 1000000
    )`;
    await sql`INSERT INTO evidence_records (
      application_id, id, company_id, source, observed_at, content,
      content_sha256, confidence, sensitivity, provenance, trace_id,
      created_by_kind, created_by_id
    ) VALUES (
      ${unrelatedApplicationId}, ${unrelatedEvidenceId}, ${companyId},
      'memory-test', now(), ${sql.json(unrelatedContent)},
      ${canonicalSha256(unrelatedContent)}, 1, 'internal', '[]', ${randomUUID()},
      'service', 'memory-test'
    )`;
    const unrelatedRecord = memoryRecord({
      applicationId: unrelatedApplicationId,
      evidenceIds: [unrelatedEvidenceId],
      content: "An unrelated application memory remains available",
    });
    await memory.retain(unrelatedRecord);

    const request = {
      companyId,
      applicationId: fixture.applicationId,
      request: {
        requestId: randomUUID(),
        evidenceId: fixture.sourceEvidenceId,
        action: "redact" as const,
        reason: "Remove the owned review overflow witness",
      },
      requestedBy: "fixture-operator",
    };
    const result = await voice.requestPrivacyAction(request);
    expect(result.invalidatedMemoryCount).toBe(1);
    await expect(voice.requestPrivacyAction(request)).resolves.toEqual(result);
    await expect(
      memory.recall({ companyId, applicationId: fixture.applicationId }),
    ).resolves.toEqual([]);
    await expect(
      memory.recall({ companyId, applicationId: unrelatedApplicationId }),
    ).resolves.toMatchObject([{ id: unrelatedRecord.id }]);
    const [state] = await sql<
      Array<{
        invalidated_at: Date | null;
        invalidations: number;
        outbox: number;
      }>
    >`
      SELECT memory.invalidated_at,
             (SELECT count(*)::int FROM memory_outbox
               WHERE memory_id = memory.id AND operation = 'invalidate') AS invalidations,
             (SELECT count(*)::int FROM memory_outbox WHERE memory_id = memory.id) AS outbox
        FROM memory_records memory WHERE memory.id = ${record.id}`;
    expect(state?.invalidated_at).toBeInstanceOf(Date);
    expect(state).toMatchObject({ invalidations: 1, outbox: 2 });
  });

  it("rechecks stored citations after a same-record replay waits through source revocation", async () => {
    const fixture = await captureObservation(4);
    const record = memoryRecord({
      applicationId: fixture.applicationId,
      derivedEvidenceId: fixture.derivedEvidenceId,
    });
    await memory.retain(record);

    const replaySql = postgres(databaseUrl, { max: 1, prepare: false });
    const gateSql = postgres(databaseUrl, { max: 1, prepare: false });
    const observerSql = postgres(databaseUrl, { max: 1, prepare: false });
    const gateKey = 824651991;
    const functionName = `block_memory_insert_${randomBytes(4).toString("hex")}`;
    const triggerName = `block_memory_insert_${randomBytes(4).toString("hex")}`;
    let gateHeld = false;
    try {
      await replaySql.unsafe(`SET search_path TO ${quote(schema)}, public`);
      const [replaySession] = await replaySql<Array<{ pid: number }>>`
        SELECT pg_backend_pid() AS pid`;
      if (!replaySession) throw new Error("Replay session did not start");
      await gateSql`SELECT pg_advisory_lock(${gateKey})`;
      gateHeld = true;
      const [gateSession] = await gateSql<Array<{ pid: number }>>`
        SELECT pg_backend_pid() AS pid`;
      if (!gateSession) throw new Error("Advisory gate session did not start");
      await sql.unsafe(`
        CREATE FUNCTION ${quote(functionName)}() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.id = '${record.id}'::uuid THEN
            PERFORM pg_advisory_xact_lock(${String(gateKey)});
          END IF;
          RETURN NEW;
        END
        $$`);
      await sql.unsafe(`
        CREATE TRIGGER ${quote(triggerName)} BEFORE INSERT ON memory_records
        FOR EACH ROW EXECUTE FUNCTION ${quote(functionName)}()`);

      const before = await sideEffectCounts(record.id);
      const replay = new PostgresCompanyMemory(replaySql).retain(record);
      let blocked = false;
      const deadline = Date.now() + 5_000;
      while (!blocked && Date.now() < deadline) {
        const [state] = await observerSql<Array<{ blocked: boolean }>>`
          SELECT ${gateSession.pid} = ANY(pg_blocking_pids(${replaySession.pid}))
            AS blocked`;
        blocked = state?.blocked ?? false;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(blocked).toBe(true);

      await sql`UPDATE integration_connections SET enabled = false
        WHERE application_id = ${fixture.applicationId}
          AND id = ${fixture.voiceConnectionId}`;
      await gateSql`SELECT pg_advisory_unlock(${gateKey})`;
      gateHeld = false;
      await expect(replay).rejects.toBeInstanceOf(MemoryPolicyError);
      expect(await sideEffectCounts(record.id)).toEqual(before);
    } finally {
      if (gateHeld) await gateSql`SELECT pg_advisory_unlock(${gateKey})`;
      await sql.unsafe(
        `DROP TRIGGER IF EXISTS ${quote(triggerName)} ON memory_records`,
      );
      await sql.unsafe(`DROP FUNCTION IF EXISTS ${quote(functionName)}()`);
      await Promise.all([
        replaySql.end({ timeout: 5 }),
        gateSql.end({ timeout: 5 }),
        observerSql.end({ timeout: 5 }),
      ]);
    }
  }, 15_000);

  it("fails closed for reserved source and kind markers without a canonical observation", async () => {
    const fixture = await captureObservation(4);
    const fakeMarkers = [
      {
        source: "lantern:owned-review-rating-observation",
        content: { kind: "ordinary_evidence" },
      },
      {
        source: "memory-test",
        content: { kind: "owned_review_rating_observation" },
      },
    ];
    for (const marker of fakeMarkers) {
      const fakeEvidenceId = randomUUID();
      await sql`INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, provenance, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${fixture.applicationId}, ${fakeEvidenceId}, ${companyId},
        ${marker.source}, now(), ${sql.json(marker.content)},
        ${canonicalSha256(marker.content)}, 1, 'internal', '[]', ${randomUUID()},
        'service', 'memory-test'
      )`;
      const record = memoryRecord({
        applicationId: fixture.applicationId,
        evidenceIds: [fakeEvidenceId],
      });
      const before = await sideEffectCounts(record.id);
      await expect(memory.retain(record)).rejects.toBeInstanceOf(
        MemoryPolicyError,
      );
      expect(await sideEffectCounts(record.id)).toEqual(before);
    }
    const nullScope = memoryRecord({
      applicationId: null,
      scope: "company",
      scopeId: null,
      evidenceIds: [fixture.derivedEvidenceId],
    });
    await expect(memory.retain(nullScope)).rejects.toBeInstanceOf(
      MemoryPolicyError,
    );
  });

  async function captureObservation(rating: number, reviewCount = 1) {
    const applicationId = randomUUID();
    const voiceConnectionId = randomUUID();
    const listingConnectionId = randomUUID();
    const externalKeySha256 = "b".repeat(64);
    const identity = accountIdentity;
    const now = new Date();
    const configuration = ApplicationConfigurationSchema.parse({
      productSummary: "Owned-review memory fixture",
      stores: { googlePlayPackage: externalAppId },
    });
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, ${`memory-${applicationId}`},
        'Owned-review memory fixture', 'active', 1000000)`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES (${applicationId}, ${sql.json(configuration)})`;
    await sql`INSERT INTO integration_connections (
      id, company_id, application_id, scope, provider, display_name,
      capabilities, granted_scopes, account_identity, manifest_revision,
      secret_ref, health_status, enabled, created_by
    ) VALUES (
      ${voiceConnectionId}, ${companyId}, ${applicationId}, 'application',
      ${googlePlayConsoleProvider}, 'Voice fixture',
      ${sql.json([customerVoiceCollectionCapability])}, ${sql.json([googlePlayPublisherScope])},
      ${identity}, 'voice-v1', 'FIXTURE_ONLY_SECRET', 'healthy', true, 'test'
    ), (
      ${listingConnectionId}, ${companyId}, ${applicationId}, 'application',
      ${googlePlayMcpProvider}, 'Listing fixture',
      ${sql.json([googlePlayListingCollectionCapability])}, ${sql.json([googlePlayPublisherScope])},
      ${identity}, 'listing-v1', 'FIXTURE_ONLY_SECRET', 'healthy', true, 'test'
    )`;

    let evidenceId = "";
    for (let index = 0; index < reviewCount; index += 1) {
      const sourceExternalKeySha256 =
        index === 0
          ? externalKeySha256
          : createHash("sha256")
              .update(`${applicationId}:${String(index)}`)
              .digest("hex");
      const observedAt = new Date(now.getTime() - 20_000 + index).toISOString();
      const voiceRunId = await createVoiceRun(applicationId, voiceConnectionId);
      const currentEvidenceId = randomUUID();
      if (index === 0) evidenceId = currentEvidenceId;
      const sourceEvidence = voiceEvidence({
        applicationId,
        evidenceId: currentEvidenceId,
        runId: voiceRunId,
        externalKeySha256: sourceExternalKeySha256,
        rating,
        observedAt,
      });
      if (rating === 0) {
        await insertAdversarialInvalidRatingEvidence(sourceEvidence);
        await sql`INSERT INTO customer_voice_items (
          application_id, company_id, provider, stream, connection_id,
          external_key_sha256, current_evidence_id, lifecycle,
          source_updated_at, first_seen_at, last_seen_at
        ) VALUES (
          ${applicationId}, ${companyId}, ${googlePlayConsoleProvider},
          ${`customer_voice.app_review.${voiceConnectionId}`}, ${voiceConnectionId},
          ${sourceExternalKeySha256}, ${currentEvidenceId}, 'active', ${observedAt}, ${observedAt}, ${observedAt}
        )`;
      } else {
        await voice.recordItem({
          companyId,
          applicationId,
          provider: googlePlayConsoleProvider,
          stream: `customer_voice.app_review.${voiceConnectionId}`,
          connectionId: voiceConnectionId,
          externalKeySha256: sourceExternalKeySha256,
          evidence: sourceEvidence,
          lifecycle: "active",
          sourceUpdatedAt: observedAt,
          seenAt: observedAt,
        });
      }
    }

    const listingRunId = randomUUID();
    const traceId = randomUUID();
    const revision = `listing-v1:${"c".repeat(64)}`;
    const snapshotContent = {
      defaultLocale: "en-US",
      localizations: [
        {
          locale: "en-US",
          name: "Owned review fixture",
          subtitle: "A scoped test listing",
          shortDescription: null,
          fullDescription: "A harmless listing fixture",
          promotionalText: null,
          keywords: [],
          releaseNotes: null,
        },
      ],
      screenshots: [],
      rating: null,
      reviews: [],
    };
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id
    ) VALUES (
      ${listingRunId}, ${companyId}, ${applicationId}, 'aso-release-manager',
      ${googlePlayListingCollectionCapability}, 'running',
      ${sql.json({ connectionId: listingConnectionId, expectedAccountIdentity: identity })},
      ${listingRunId}, ${traceId}, 'human', 'test'
    )`;
    const listingEvidenceId = EvidenceIdSchema.parse(randomUUID());
    const listingContent = {
      kind: "store_listing_snapshot",
      platform: "google_play",
      externalAppId,
      sourceRevision: revision,
      contentSha256: canonicalSha256(snapshotContent),
    };
    const listingEvidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: listingEvidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: now.toISOString(),
      createdBy: { kind: "service", id: "google-play-mcp-collector" },
      traceId,
      causationId: listingRunId,
      correlationId: listingRunId,
      provenance: [
        {
          kind: "tool",
          source: googlePlayMcpProvider,
          observedAt: now.toISOString(),
          contentSha256: "c".repeat(64),
          revision: "listing-v1",
        },
      ],
      source: `${googlePlayMcpProvider}:store-listing`,
      observedAt: now.toISOString(),
      content: listingContent,
      contentSha256: canonicalSha256(listingContent),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
    const snapshot = await listings.recordCollectedSnapshot(
      applicationId,
      listingEvidence,
      {
        requestId: IdempotencyKeySchema.parse(randomUUID()),
        platform: "google_play",
        externalAppId,
        sourceRevision: revision,
        sourceUpdatedAt: now.toISOString(),
        collectedAt: now.toISOString(),
        evidenceIds: [listingEvidenceId],
        content: snapshotContent,
      },
      "google-play-mcp-collector",
    );
    const derivedEvidenceId = snapshot.ownedReviewRatingObservation?.evidenceId;
    if (!derivedEvidenceId) {
      throw new Error(
        "Canonical listing capture did not produce owned-review Evidence",
      );
    }
    return {
      applicationId,
      voiceConnectionId,
      externalKeySha256,
      sourceEvidenceId: evidenceId,
      listingEvidenceId,
      derivedEvidenceId,
    };
  }

  async function createVoiceRun(applicationId: string, connectionId: string) {
    const runId = randomUUID();
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id
    ) VALUES (
      ${runId}, ${companyId}, ${applicationId}, 'researcher',
      ${customerVoiceCollectionCapability}, 'running',
      ${sql.json({
        provider: googlePlayConsoleProvider,
        connectionId,
        expectedAccountIdentity: accountIdentity,
      })},
      ${runId}, ${runId}, 'human', 'test'
    )`;
    return runId;
  }

  function voiceEvidence(input: {
    applicationId: string;
    evidenceId: string;
    runId: string;
    externalKeySha256: string;
    rating: number;
    observedAt: string;
  }): Evidence {
    const content: CustomerVoiceEvidenceContent = {
      kind: "customer_voice",
      schemaVersion: "1.0.0",
      sourceKind: "app_review",
      provider: googlePlayConsoleProvider,
      externalKeySha256: input.externalKeySha256,
      lifecycle: "active",
      rating: input.rating,
      locale: "en-US",
      text: "A harmless owned-review fixture",
      redactions: {},
      untrusted: true,
    };
    const rawEvidence = {
      id: input.evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId: input.applicationId,
      createdAt: input.observedAt,
      createdBy: { kind: "service", id: "customer-voice-collector" },
      traceId: input.runId,
      causationId: input.runId,
      correlationId: input.runId,
      provenance: [],
      source: "customer_voice:google-play-console:app_review",
      observedAt: input.observedAt,
      content,
      contentSha256: canonicalSha256(content),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    };
    if (input.rating === 0) return rawEvidence as Evidence;
    return parseCompanyDefinition<Evidence>("Evidence", rawEvidence);
  }

  async function insertAdversarialInvalidRatingEvidence(evidence: Evidence) {
    await sql`INSERT INTO evidence_records (
      application_id, id, company_id, source, observed_at, content,
      content_sha256, confidence, sensitivity, provenance, trace_id,
      causation_id, correlation_id, created_by_kind, created_by_id
    ) VALUES (
      ${evidence.applicationId}, ${evidence.id}, ${evidence.companyId},
      ${evidence.source}, ${evidence.observedAt}, ${sql.json(evidence.content)},
      ${evidence.contentSha256}, ${evidence.confidence}, ${evidence.sensitivity},
      ${sql.json(evidence.provenance)}, ${evidence.traceId}, ${evidence.causationId},
      ${evidence.correlationId}, ${evidence.createdBy.kind}, ${evidence.createdBy.id}
    )`;
  }

  function memoryRecord(fixture: {
    applicationId: string | null;
    derivedEvidenceId?: string;
    evidenceIds?: string[];
    scope?: MemoryRecord["scope"];
    scopeId?: string | null;
    supersedesId?: string | null;
    content?: string;
    confidence?: number;
  }): MemoryRecord {
    return {
      id: randomUUID(),
      type: "memory_record",
      schemaVersion: "1.0.0",
      companyId,
      applicationId: fixture.applicationId,
      createdAt: new Date().toISOString(),
      createdBy: { kind: "agent", id: "growth-analyst" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [],
      memoryClass: "semantic",
      scope:
        fixture.scope ?? (fixture.applicationId ? "application" : "company"),
      scopeId: fixture.scopeId ?? fixture.applicationId,
      sensitivity: "internal",
      content:
        fixture.content ??
        "A bounded rating trend from current owned-review evidence",
      confidence: fixture.confidence ?? 0.8,
      validFrom: "2020-01-01T00:00:00.000Z",
      validUntil: null,
      evidenceIds:
        fixture.evidenceIds ??
        (fixture.derivedEvidenceId ? [fixture.derivedEvidenceId] : []),
      supersedesId: fixture.supersedesId ?? null,
      invalidatedAt: null,
    };
  }

  function rankedMemory(id: string): RankedCompanyMemory {
    const derived = {
      name: "fixture-ranker",
      recall: async () => [
        {
          id,
          score: 0.9,
          intent: "research",
          matchedVia: "semantic",
          signals: {},
        },
      ],
    };
    return new RankedCompanyMemory(
      memory,
      derived as never,
      createLogger({ service: "owned-review-memory-test", level: "silent" }),
    );
  }

  async function isCurrent(applicationId: string, evidenceId: string) {
    const [row] = await sql<Array<{ current: boolean }>>`
      SELECT owned_review_rating_observation_is_current(
        ${applicationId}::uuid, ${evidenceId}::uuid
      ) AS current`;
    return row?.current ?? false;
  }

  async function sideEffectCounts(memoryId: string) {
    const [row] = await sql<
      Array<{ memories: number; events: number; outbox: number; links: number }>
    >`
      SELECT
        (SELECT count(*)::int FROM memory_records WHERE id = ${memoryId}) AS memories,
        (SELECT count(*)::int FROM company_events
          WHERE aggregate_id = ${memoryId} AND event_type IN ('memory.retained', 'memory.superseded')) AS events,
        (SELECT count(*)::int FROM memory_outbox WHERE memory_id = ${memoryId}) AS outbox,
        (SELECT count(*)::int FROM memory_evidence WHERE memory_id = ${memoryId}) AS links`;
    return row ?? { memories: 0, events: 0, outbox: 0, links: 0 };
  }
}
