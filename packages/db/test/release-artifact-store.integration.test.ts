import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PostgresReleaseArtifactStore,
  ReleaseArtifactConflictError,
  ReleaseArtifactNotFoundError,
} from "../src/release-artifact-store.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (!databaseUrl) {
  describe.skip("release artifact PostgreSQL integration", () => {
    it("requires TEST_DATABASE_URL", () => expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_release_artifact_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "faaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "81111111-1111-4111-8111-111111111111";
  const otherApplicationId = "82222222-2222-4222-8222-222222222222";
  const campaignId = "91111111-1111-4111-8111-111111111111";
  const artifactEvidenceId = "a1111111-1111-4111-8111-111111111111";
  const testEvidenceId = "a2222222-2222-4222-8222-222222222222";
  const foreignEvidenceId = "a3333333-3333-4333-8333-333333333333";
  let sql: ReturnType<typeof postgres>;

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
    await setup`INSERT INTO companies (id, slug, name, status) VALUES (${companyId}, 'release-company', 'Release Company', 'active')`;
    await setup`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${applicationId}, ${companyId}, 'release-app', 'Release App', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'other-release-app', 'Other App', 'active', 1000000)
    `;
    await setup`
      INSERT INTO campaigns
        (application_id, id, name, brief, created_by)
      VALUES
        (${applicationId}, ${campaignId}, '2.4 launch', ${setup.json({
          objective: "Ship safely",
          audience: "Growers",
          message: "Reliable release",
          offer: null,
          constraints: [],
        })}, 'operator-1')
    `;
    for (const [appId, evidenceId, marker] of [
      [applicationId, artifactEvidenceId, "artifact"],
      [applicationId, testEvidenceId, "tests"],
      [otherApplicationId, foreignEvidenceId, "foreign"],
    ] as const) {
      const content =
        marker === "artifact"
          ? {
              kind: "release_artifact_attestation",
              artifactUrl: "https://ci.example/artifacts/240.aab",
              sha256: "a".repeat(64),
              byteSize: 1024,
              commitSha: "abcdef1234567",
              observedAt: "2026-09-09T00:00:00.000Z",
            }
          : marker === "tests"
            ? {
                kind: "release_test_result",
                suite: "quality",
                status: "passed",
                commitSha: "abcdef1234567",
                completedAt: "2026-09-09T00:00:00.000Z",
              }
            : { marker };
      await setup`
        INSERT INTO evidence_records
          (application_id, id, company_id, source, observed_at, content,
           content_sha256, confidence, sensitivity, trace_id,
           created_by_kind, created_by_id)
        VALUES
          (${appId}, ${evidenceId}, ${companyId}, 'ci',
           '2026-09-09T00:00:00.000Z', ${setup.json(content)},
           ${marker === "artifact" ? "a".repeat(64) : marker === "tests" ? "b".repeat(64) : "c".repeat(64)},
           1, 'internal', ${randomUUID()}, 'service', 'ci')
      `;
    }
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

  it("registers idempotently and verifies exact application-scoped evidence", async () => {
    const store = new PostgresReleaseArtifactStore(sql);
    const registration = input("release-artifact-001", "a".repeat(64), "240");
    const first = await store.register(
      applicationId,
      registration,
      "operator-1",
    );
    const repeated = await store.register(
      applicationId,
      registration,
      "operator-1",
    );
    expect(repeated.id).toBe(first.id);
    expect(first).toMatchObject({
      status: "unverified",
      revision: 1,
      campaignId,
    });

    await expect(
      store.register(
        applicationId,
        { ...registration, build: "reused-differently" },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ReleaseArtifactConflictError);

    const verified = await store.verify(
      applicationId,
      first.id,
      {
        requestId: "release-verify-001",
        expectedVersion: 1,
        artifactEvidenceId,
        testEvidenceIds: [testEvidenceId],
      },
      "operator-1",
    );
    expect(verified).toMatchObject({ status: "verified", revision: 2 });
    expect(verified.verification?.testEvidenceIds).toEqual([testEvidenceId]);
    await expect(store.list(otherApplicationId)).resolves.toEqual([]);
  });

  it("rejects checksum drift and foreign evidence instead of marking ready", async () => {
    const store = new PostgresReleaseArtifactStore(sql);
    const artifact = await store.register(
      applicationId,
      input("release-artifact-002", "d".repeat(64), "241"),
      "operator-1",
    );
    await expect(
      store.verify(
        applicationId,
        artifact.id,
        {
          requestId: "release-verify-foreign",
          expectedVersion: 1,
          artifactEvidenceId: foreignEvidenceId,
          testEvidenceIds: [testEvidenceId],
        },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ReleaseArtifactNotFoundError);

    const rejected = await store.verify(
      applicationId,
      artifact.id,
      {
        requestId: "release-verify-mismatch",
        expectedVersion: 1,
        artifactEvidenceId,
        testEvidenceIds: [testEvidenceId],
      },
      "operator-1",
    );
    expect(rejected.status).toBe("rejected");

    const events = await sql<Array<{ event_type: string }>>`
      SELECT event_type FROM company_events
       WHERE application_id = ${applicationId}
         AND aggregate_id = ${artifact.id}
       ORDER BY occurred_at
    `;
    expect(events.map((event) => event.event_type)).toEqual([
      "release_artifact.registered",
      "release_artifact.rejected",
    ]);
  });

  function input(requestId: string, sha256: string, build: string) {
    return {
      requestId,
      campaignId,
      platform: "google_play" as const,
      kind: "aab" as const,
      version: "2.4.0",
      build,
      downloadUrl: `https://ci.example/artifacts/${build}.aab`,
      sha256,
      byteSize: 1024,
      ci: {
        provider: "github-actions",
        repository: "roman/spore",
        workflow: "release",
        runId: build,
        runUrl: `https://github.com/roman/spore/actions/runs/${build}`,
        commitSha: "abcdef1234567",
        ref: "refs/tags/v2.4.0",
      },
    };
  }
}
