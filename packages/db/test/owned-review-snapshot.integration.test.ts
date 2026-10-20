import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  OwnedReviewRatingObservationContentSchema,
  OwnedReviewRatingObservationEvidenceContentSchema,
  type OwnedReviewRatingObservationEvidenceContent,
} from "@lantern/contracts";
import {
  verifiedOwnedReviewRatingEvidenceContent,
  type OwnedReviewObservationBatchRow,
} from "../src/owned-review-snapshot-read.js";
import { canonicalSha256 } from "../src/canonical-json.js";

const sampledAt = "2026-10-20T12:00:00.000Z";
const windowStart = "2026-09-20T12:00:00.000Z";
const applicationId = "00000000-0000-4000-8000-000000000001";
const snapshotId = "00000000-0000-4000-8000-000000000002";
const connectionId = "00000000-0000-4000-8000-000000000003";
const runId = "00000000-0000-4000-8000-000000000004";
const firstSourceEvidenceId = "00000000-0000-4000-8000-000000000101";
const secondSourceEvidenceId = "00000000-0000-4000-8000-000000000102";
const derivedEvidenceId = "00000000-0000-4000-8000-000000000201";
const companyId = "00000000-0000-4000-8000-000000000301";

function verifierSampleRow() {
  const full = OwnedReviewRatingObservationContentSchema.parse({
    schemaVersion: "1.0.0",
    kind: "owned_review_rating_observation",
    applicationId,
    listingSnapshotId: snapshotId,
    listingRevisionSha256: "a".repeat(64),
    platform: "google_play",
    externalAppId: "com.example.reviewfixture",
    sampledAt,
    windowStart,
    windowEnd: sampledAt,
    source: {
      connectionId,
      accountIdentity: "applications/com.example.reviewfixture",
      manifestRevision: "manifest-r7",
      state: "healthy",
      partial: false,
      lastAttemptAt: sampledAt,
      lastSuccessAt: "2026-10-20T11:59:00.000Z",
      freshUntil: "2026-10-20T12:05:00.000Z",
    },
    coverageState: "observed",
    sampleLimitReached: false,
    reviewCount: 2,
    ratedReviewCount: 2,
    unratedReviewCount: 0,
    invalidReviewCount: 0,
    averageRating: 3,
    ratingCounts: { 1: 0, 2: 0, 3: 2, 4: 0, 5: 0 },
    eligibleEvidenceIds: [firstSourceEvidenceId, secondSourceEvidenceId],
    sourceEvidenceRefs: [
      {
        evidenceId: firstSourceEvidenceId,
        contentSha256: "b".repeat(64),
        observedAt: "2026-10-19T10:00:00.000Z",
        sourceUpdatedAt: "2026-10-19T09:00:00.000Z",
        collectionRunId: runId,
      },
      {
        evidenceId: secondSourceEvidenceId,
        contentSha256: "c".repeat(64),
        observedAt: "2026-10-19T11:00:00.000Z",
        sourceUpdatedAt: "2026-10-19T10:00:00.000Z",
        collectionRunId: runId,
      },
    ],
    overflowEvidenceRef: null,
  });
  const observationSha256 = canonicalSha256(full);
  const compact = OwnedReviewRatingObservationEvidenceContentSchema.parse({
    schemaVersion: "1.0.0",
    kind: "owned_review_rating_observation",
    applicationId,
    listingSnapshotId: snapshotId,
    listingRevisionSha256: full.listingRevisionSha256,
    observationSha256,
    platform: "google_play",
    externalAppId: "com.example.reviewfixture",
    sampledAt,
    windowStart,
    windowEnd: sampledAt,
    coverageState: "observed",
    sampleLimitReached: false,
    reviewCount: 2,
    ratedReviewCount: 2,
    unratedReviewCount: 0,
    invalidReviewCount: 0,
    averageRating: 3,
    ratingCounts: { 1: 0, 2: 0, 3: 2, 4: 0, 5: 0 },
  });
  const row: OwnedReviewObservationBatchRow = {
    application_id: applicationId,
    evidence_id: derivedEvidenceId,
    observation_sha256: observationSha256,
    full_content: full,
    evidence_content: compact,
    stored_evidence_content: compact,
    evidence_content_sha256: canonicalSha256(compact),
    evidence_company_id: companyId,
    evidence_observed_at: new Date(sampledAt),
    evidence_sensitivity: "internal",
    evidence_source: "lantern:owned-review-rating-observation",
    evidence_created_by_id: "store-listing-review-snapshot",
    is_current: true,
  };
  return { full, compact, row };
}

function alternateSha256(value: string): string {
  return value === "0".repeat(64) ? "1".repeat(64) : "0".repeat(64);
}

describe("verifiedOwnedReviewRatingEvidenceContent", () => {
  it("accepts an independently specified full and compact positive control", () => {
    const { compact, row } = verifierSampleRow();
    expect(verifiedOwnedReviewRatingEvidenceContent(row)).toEqual(compact);
  });

  it("rejects a schema-valid full payload with an unchanged authoritative digest", () => {
    const { full, compact, row } = verifierSampleRow();
    const changedFull = OwnedReviewRatingObservationContentSchema.parse({
      ...full,
      listingRevisionSha256: alternateSha256(full.listingRevisionSha256),
    });
    expect(
      OwnedReviewRatingObservationContentSchema.safeParse(changedFull).success,
    ).toBe(true);
    expect(
      OwnedReviewRatingObservationEvidenceContentSchema.safeParse(compact)
        .success,
    ).toBe(true);
    expect(canonicalSha256(changedFull)).not.toBe(row.observation_sha256);
    expect(
      verifiedOwnedReviewRatingEvidenceContent({
        ...row,
        full_content: changedFull,
      }),
    ).toBeNull();
  });

  it("rejects a schema-valid compact mutation even when its stored copy and digest agree", () => {
    const { compact, row } = verifierSampleRow();
    const changedCompact =
      OwnedReviewRatingObservationEvidenceContentSchema.parse({
        ...compact,
        coverageState: "partial",
      });
    expect(
      OwnedReviewRatingObservationEvidenceContentSchema.safeParse(
        changedCompact,
      ).success,
    ).toBe(true);
    expect(
      verifiedOwnedReviewRatingEvidenceContent({
        ...row,
        evidence_content: changedCompact,
        stored_evidence_content: changedCompact,
        evidence_content_sha256: canonicalSha256(changedCompact),
      }),
    ).toBeNull();
  });

  it("rejects a mismatched persisted Evidence digest", () => {
    const { row } = verifierSampleRow();
    expect(
      verifiedOwnedReviewRatingEvidenceContent({
        ...row,
        evidence_content_sha256: alternateSha256(row.evidence_content_sha256),
      }),
    ).toBeNull();
  });

  it("rejects schema-valid stored Evidence content that differs from the compact observation", () => {
    const { compact, row } = verifierSampleRow();
    const changedStoredContent: OwnedReviewRatingObservationEvidenceContent =
      OwnedReviewRatingObservationEvidenceContentSchema.parse({
        ...compact,
        coverageState: "partial",
      });
    expect(
      OwnedReviewRatingObservationEvidenceContentSchema.safeParse(
        changedStoredContent,
      ).success,
    ).toBe(true);
    expect(
      verifiedOwnedReviewRatingEvidenceContent({
        ...row,
        stored_evidence_content: changedStoredContent,
      }),
    ).toBeNull();
  });

  it("rejects an otherwise valid compact observation bound to a different full digest", () => {
    const { compact, row } = verifierSampleRow();
    const alternateCompact =
      OwnedReviewRatingObservationEvidenceContentSchema.parse({
        ...compact,
        observationSha256: alternateSha256(compact.observationSha256),
      });
    const digest = canonicalSha256(alternateCompact);
    expect(
      OwnedReviewRatingObservationEvidenceContentSchema.safeParse(
        alternateCompact,
      ).success,
    ).toBe(true);
    expect(
      verifiedOwnedReviewRatingEvidenceContent({
        ...row,
        evidence_content: alternateCompact,
        stored_evidence_content: alternateCompact,
        evidence_content_sha256: digest,
      }),
    ).toBeNull();
  });

  it("rejects an Evidence observed_at that differs from sampledAt", () => {
    const { row } = verifierSampleRow();
    expect(
      verifiedOwnedReviewRatingEvidenceContent({
        ...row,
        evidence_observed_at: new Date("2026-10-20T12:00:01.000Z"),
      }),
    ).toBeNull();
  });

  it("rejects an observation that is no longer current", () => {
    const { row } = verifierSampleRow();
    expect(
      verifiedOwnedReviewRatingEvidenceContent({ ...row, is_current: false }),
    ).toBeNull();
  });
});

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("owned review snapshot PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_owned_review_snapshot_${randomBytes(6).toString("hex")}`;
  const quotedSchema = `"${schema.replace(/"/g, '""')}"`;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quotedSchema}`);
    await sql.unsafe(`SET search_path TO ${quotedSchema}, public`);
    await sql`SELECT pg_advisory_lock(724651989)`;
    try {
      const directory = new URL("../migrations/", import.meta.url);
      for (const name of readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort())
        await sql.unsafe(readFileSync(new URL(name, directory), "utf8"));
    } finally {
      await sql`SELECT pg_advisory_unlock(724651989)`;
    }
  }, 30_000);

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quotedSchema} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("uses invoker SQL functions with fixed catalog search paths and resists temp relation shadowing", async () => {
    const functions = await sql<
      Array<{
        name: string;
        security_definer: boolean;
        config: string[] | null;
      }>
    >`
      SELECT procedure.proname AS name, procedure.prosecdef AS security_definer,
        procedure.proconfig AS config
      FROM pg_proc procedure
      JOIN pg_namespace namespace ON namespace.oid = procedure.pronamespace
      WHERE namespace.nspname = ${schema}
        AND procedure.proname IN (
          'owned_review_rating_source_is_eligible',
          'owned_review_rating_observation_is_current'
        )
      ORDER BY procedure.proname
    `;
    expect(functions).toHaveLength(2);
    for (const procedure of functions) {
      expect(procedure.security_definer).toBe(false);
      expect(procedure.config).toContain("search_path=pg_catalog");
    }

    const applicationId = randomUUID();
    const evidenceId = randomUUID();
    await sql.begin(async (transaction) => {
      await transaction.unsafe(
        `CREATE TEMP TABLE applications (id uuid, company_id uuid)`,
      );
      await transaction.unsafe(
        `CREATE TEMP TABLE application_configurations (application_id uuid, configuration jsonb)`,
      );
      await transaction.unsafe(
        `CREATE TEMP TABLE evidence_records (id uuid, application_id uuid)`,
      );
      await transaction.unsafe(
        `CREATE TEMP TABLE store_listing_owned_review_observations (application_id uuid, evidence_id uuid)`,
      );
      await transaction.unsafe(
        `SET LOCAL search_path TO pg_temp, ${quotedSchema}, public`,
      );
      const [eligible] = await transaction<{ eligible: boolean }[]>`
        SELECT owned_review_rating_source_is_eligible(
          ${applicationId}::uuid, ${evidenceId}::uuid, ${randomUUID()}::uuid,
          'applications/com.example.shadow',
          clock_timestamp() - interval '30 days', clock_timestamp(), clock_timestamp()
        ) AS eligible
      `;
      expect(eligible?.eligible).toBe(false);
      const [current] = await transaction<{ current: boolean }[]>`
        SELECT owned_review_rating_observation_is_current(
          ${applicationId}::uuid, ${evidenceId}::uuid
        ) AS current
      `;
      expect(current?.current).toBe(false);
    });
  });
}
