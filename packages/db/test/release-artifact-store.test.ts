import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { RegisterReleaseArtifactRequestSchema } from "@lantern/contracts";
import {
  evaluateReleaseArtifactVerification,
  PostgresReleaseArtifactStore,
  ReleaseArtifactConflictError,
  ReleaseArtifactNotFoundError,
} from "../src/release-artifact-store.js";
import { canonicalSha256 } from "../src/canonical-json.js";

const attestation = {
  kind: "release_artifact_attestation" as const,
  artifactUrl: "https://ci.example/artifacts/app.aab",
  sha256: "a".repeat(64),
  byteSize: 1024,
  commitSha: "abcdef1234567",
  observedAt: "2026-09-09T00:00:00.000Z",
};
const passedTest = {
  kind: "release_test_result" as const,
  suite: "quality",
  status: "passed" as const,
  commitSha: attestation.commitSha,
  completedAt: "2026-09-09T00:00:00.000Z",
};
const registered = {
  sha256: attestation.sha256,
  byteSize: attestation.byteSize,
  downloadUrl: attestation.artifactUrl,
  ci: { commitSha: attestation.commitSha },
};

describe("evaluateReleaseArtifactVerification", () => {
  it("verifies only exact artifact and all-passing same-commit tests", () => {
    expect(
      evaluateReleaseArtifactVerification({
        registered,
        attestation,
        testResults: [passedTest],
      }),
    ).toBe("verified");
  });

  it("maps scoped unverified and verified release artifact reads", async () => {
    const applicationId = "11111111-1111-4111-8111-111111111111";
    const campaignId = "22222222-2222-4222-8222-222222222222";
    const queries: string[] = [];
    let rows: unknown[] = [row()];
    const sql = ((strings: TemplateStringsArray) => {
      queries.push(strings.join(""));
      return Promise.resolve(rows);
    }) as unknown as Sql;
    const store = new PostgresReleaseArtifactStore(sql);

    await expect(store.list(applicationId)).resolves.toEqual([
      expect.objectContaining({ status: "unverified", verification: null }),
    ]);
    rows = [
      row({
        status: "verified",
        revision: 2,
        artifact_evidence_id: "44444444-4444-4444-8444-444444444444",
        test_evidence_ids: ["55555555-5555-4555-8555-555555555555"],
        observed_sha256: "a".repeat(64),
        observed_byte_size: "1024",
        verified_at: new Date("2026-09-09T00:01:00.000Z"),
        verified_by: "operator-1",
        created_at: new Date("2026-09-09T00:00:00.000Z"),
      }),
    ];
    await expect(store.list(applicationId, campaignId)).resolves.toEqual([
      expect.objectContaining({
        status: "verified",
        verification: expect.objectContaining({ observedByteSize: 1024 }),
      }),
    ]);
    expect(queries[0]).not.toContain("campaign_id =");
    expect(queries[1]).toContain("campaign_id =");

    rows = [row()];
    await expect(store.get(applicationId, row().id)).resolves.toEqual(
      expect.objectContaining({ id: row().id, applicationId }),
    );
    rows = [];
    await expect(store.get(applicationId, row().id)).resolves.toBeNull();
    expect(queries[2]).toContain("application_id =");
    expect(queries[2]).toContain("id =");
  });

  it("replays exact registration and rejects idempotency, build, and scope conflicts", async () => {
    const request = RegisterReleaseArtifactRequestSchema.parse({
      requestId: "release-artifact-001",
      campaignId: "22222222-2222-4222-8222-222222222222",
      platform: "google_play",
      kind: "aab",
      version: "2.4.0",
      build: "240",
      downloadUrl: attestation.artifactUrl,
      sha256: attestation.sha256,
      byteSize: attestation.byteSize,
      ci: {
        provider: "github-actions",
        repository: "roman/spore",
        workflow: "release",
        runId: "123",
        runUrl: "https://github.com/roman/spore/actions/runs/123",
        commitSha: attestation.commitSha,
        ref: "refs/tags/v2.4.0",
      },
    });
    const exact = row({ request_sha256: canonicalSha256(request) });

    await expect(
      new PostgresReleaseArtifactStore(
        registrationSql({ existing: [exact] }),
      ).register(exact.application_id, request, "operator-1"),
    ).resolves.toEqual(expect.objectContaining({ id: exact.id }));

    await expect(
      new PostgresReleaseArtifactStore(
        registrationSql({
          existing: [row({ request_sha256: "f".repeat(64) })],
        }),
      ).register(exact.application_id, request, "operator-1"),
    ).rejects.toBeInstanceOf(ReleaseArtifactConflictError);

    await expect(
      new PostgresReleaseArtifactStore(
        registrationSql({ existing: [], existingBuild: [exact] }),
      ).register(exact.application_id, request, "operator-1"),
    ).rejects.toBeInstanceOf(ReleaseArtifactConflictError);

    await expect(
      new PostgresReleaseArtifactStore(
        registrationSql({ existing: [], existingBuild: [], owner: [] }),
      ).register(exact.application_id, request, "operator-1"),
    ).rejects.toBeInstanceOf(ReleaseArtifactNotFoundError);
  });

  it.each([
    ["checksum", { registered: { ...registered, sha256: "b".repeat(64) } }],
    ["byte size", { registered: { ...registered, byteSize: 2048 } }],
    [
      "URL",
      {
        registered: {
          ...registered,
          downloadUrl: "https://other.example/app.aab",
        },
      },
    ],
    ["missing CI", { registered: { ...registered, ci: null } }],
    ["scalar CI", { registered: { ...registered, ci: "invalid" } }],
    ["missing CI commit", { registered: { ...registered, ci: {} } }],
    [
      "non-string CI commit",
      { registered: { ...registered, ci: { commitSha: 123 } } },
    ],
    [
      "CI commit",
      { registered: { ...registered, ci: { commitSha: "bbbbbbb" } } },
    ],
    [
      "failed test",
      { testResults: [{ ...passedTest, status: "failed" as const }] },
    ],
    ["test commit", { testResults: [{ ...passedTest, commitSha: "ccccccc" }] }],
  ])("rejects %s mismatch", (_name, override) => {
    expect(
      evaluateReleaseArtifactVerification({
        registered,
        attestation,
        testResults: [passedTest],
        ...override,
      }),
    ).toBe("rejected");
  });
});

function row(overrides: Record<string, unknown> = {}) {
  return {
    application_id: "11111111-1111-4111-8111-111111111111",
    id: "33333333-3333-4333-8333-333333333333",
    campaign_id: "22222222-2222-4222-8222-222222222222",
    platform: "google_play",
    kind: "aab",
    version_name: "2.4.0",
    build_number: "240",
    download_url: attestation.artifactUrl,
    sha256: attestation.sha256,
    byte_size: "1024",
    ci_provenance: {
      provider: "github-actions",
      repository: "roman/spore",
      workflow: "release",
      runId: "123",
      runUrl: "https://github.com/roman/spore/actions/runs/123",
      commitSha: attestation.commitSha,
      ref: "refs/tags/v2.4.0",
    },
    status: "unverified",
    revision: 1,
    artifact_evidence_id: null,
    test_evidence_ids: [],
    observed_sha256: null,
    observed_byte_size: null,
    verified_at: null,
    verified_by: null,
    request_sha256: "b".repeat(64),
    created_by: "operator-1",
    created_at: "2026-09-09T00:00:00.000Z",
    updated_at: "2026-09-09T00:00:00.000Z",
    ...overrides,
  };
}

function registrationSql(state: {
  existing: unknown[];
  existingBuild?: unknown[];
  owner?: unknown[];
}): Sql {
  const sql = ((strings: TemplateStringsArray) => {
    const query = strings.join("");
    if (query.includes("pg_advisory_xact_lock")) return Promise.resolve([]);
    if (query.includes("request_id =")) return Promise.resolve(state.existing);
    if (query.includes("version_name =")) {
      return Promise.resolve(state.existingBuild ?? []);
    }
    if (query.includes("JOIN campaigns")) {
      return Promise.resolve(state.owner ?? []);
    }
    throw new Error(`Unexpected release registration query: ${query}`);
  }) as unknown as Sql;
  sql.begin = (async (
    callback: (transaction: typeof sql) => Promise<unknown>,
  ) => callback(sql)) as unknown as typeof sql.begin;
  return sql;
}
